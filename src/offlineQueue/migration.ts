import { AnyAction } from 'redux';
import { EnqueuedAction } from '../types';
import {
  DEFAULT_STATION_ID,
  DEFAULT_STATION_NAME,
  HydrationResult,
  QueueEntry,
  QuarantinedItem,
  SerializedQueueEntry,
} from './types';

export interface MigrateOptions {
  now?: () => number;
  /**
   * Optional adapter turning a legacy action id into a full replayable
   * action. The default reconstructs `{ type: <id> }` with legacy metadata.
   */
  legacyActionMapper?: (id: string, index: number) => EnqueuedAction;
}

const ID_DELIMITER = /[,，;；、|\r\n]+/;
const PLAUSIBLE_ID = /^[\w:.\-一-龥]+$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An object carrying a string `type`, i.e. a Redux/Flux action. */
export function isActionLike(value: unknown): value is AnyAction {
  return isPlainObject(value) && typeof value.type === 'string';
}

/**
 * Deterministic JSON stringify with sorted object keys, so two actions with
 * the same content but different key insertion order get the same fingerprint.
 */
export function stableStringify(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') {
      return input;
    }
    if (Array.isArray(input)) {
      return input.map(normalize);
    }
    const record = input as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        const child = record[key];
        if (typeof child === 'function') {
          return acc;
        }
        acc[key] = normalize(child);
        return acc;
      }, {});
  };
  return JSON.stringify(normalize(value));
}

const SIGNING_KEY_FIELDS = [
  'dedupeKey',
  'signingId',
  'idempotencyKey',
  'signOffId',
  'signatureId',
];

const ORDER_ID_FIELDS = [
  'signingId',
  'signOffId',
  'signatureId',
  'orderId',
  'orderNo',
  'id',
];

function pickField(source: unknown, fields: string[]): string | undefined {
  if (!isPlainObject(source)) {
    return undefined;
  }
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    const value = source[field];
    if (value !== undefined && value !== null && value !== '') {
      return String(value);
    }
  }
  return undefined;
}

function readStationId(source: unknown): string | undefined {
  const direct = pickField(source, ['stationId', 'stationCode']);
  if (direct) {
    return direct;
  }
  if (isPlainObject(source)) {
    if (typeof source.station === 'string' && source.station !== '') {
      return source.station;
    }
    if (isPlainObject(source.station)) {
      return pickField(source.station, ['id', 'code']);
    }
  }
  return undefined;
}

function readStationName(source: unknown): string | undefined {
  const direct = pickField(source, ['stationName']);
  if (direct) {
    return direct;
  }
  if (isPlainObject(source) && isPlainObject(source.station)) {
    return pickField(source.station, ['name']);
  }
  return undefined;
}

/**
 * Resolve the stable idempotency key of a sign-off.
 * Explicit meta keys win, then order identifiers in the payload, then a
 * content fingerprint for generic actions.
 */
export function resolveSigningKey(
  action: EnqueuedAction,
  explicitKey?: string,
): string {
  if (explicitKey && String(explicitKey).trim() !== '') {
    return `sign:${String(explicitKey).trim()}`;
  }
  if (typeof action === 'function') {
    return `thunk:${action.toString()}`;
  }
  if (!isActionLike(action)) {
    return `unknown:${String(action)}`;
  }
  const meta = isPlainObject(action.meta) ? action.meta : {};
  const metaKey = pickField(meta, SIGNING_KEY_FIELDS);
  if (metaKey) {
    return `${action.type}::${metaKey}`;
  }
  const payloadKey = pickField(action.payload, ORDER_ID_FIELDS);
  if (payloadKey) {
    return `${action.type}::${payloadKey}`;
  }
  return `fp::${action.type}::${stableStringify(action)}`;
}

/** Resolve the station attribution of an action, defaulting to HQ. */
export function resolveStation(
  action: EnqueuedAction,
  override?: { stationId?: string; stationName?: string },
): { stationId: string; stationName?: string } {
  if (override && override.stationId) {
    return {
      stationId: String(override.stationId),
      stationName: override.stationName
        ? String(override.stationName)
        : undefined,
    };
  }
  if (isActionLike(action)) {
    const meta = isPlainObject(action.meta) ? action.meta : {};
    const payload = isPlainObject(action.payload) ? action.payload : {};
    const metaStation = readStationId(meta);
    const payloadStation = readStationId(payload);
    const stationId = metaStation || payloadStation;
    if (stationId) {
      const stationName = readStationName(meta) || readStationName(payload);
      return { stationId, stationName };
    }
  }
  return { stationId: DEFAULT_STATION_ID, stationName: DEFAULT_STATION_NAME };
}

/**
 * Parse the legacy "sequence of action ids" notation.
 * Supports JSON arrays of primitive ids and delimiter-separated plain text.
 */
export function parseLegacyIdSequence(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return [];
  }
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every(
          item => typeof item === 'string' || typeof item === 'number',
        )
      ) {
        return parsed.map(item => String(item));
      }
    } catch {
      // fall through to delimiter parsing
    }
  }
  if (ID_DELIMITER.test(trimmed)) {
    const ids = trimmed
      .split(ID_DELIMITER)
      .map(token => token.trim())
      .filter(token => token !== '');
    if (ids.length > 0 && ids.every(id => PLAUSIBLE_ID.test(id))) {
      return ids;
    }
    return null;
  }
  if (PLAUSIBLE_ID.test(trimmed)) {
    return [trimmed];
  }
  return null;
}

function buildLegacyEntry(
  id: string,
  index: number,
  options: MigrateOptions,
  now: number,
): QueueEntry {
  const action: EnqueuedAction = options.legacyActionMapper
    ? options.legacyActionMapper(id, index)
    : {
        type: id,
        payload: {
          legacyActionId: id,
        },
        meta: {
          legacyActionId: id,
          migratedFromLegacy: true,
        },
      };
  const station = resolveStation(action);
  return {
    id: `legacy-${index + 1}-${id}`,
    key: `legacy:${id}`,
    seq: index + 1,
    action,
    stationId: station.stationId || DEFAULT_STATION_ID,
    stationName: station.stationName || DEFAULT_STATION_NAME,
    createdAt: now,
    quotaReserved: false,
    migrated: true,
  };
}

function isSerializedEntryLike(value: unknown): value is SerializedQueueEntry {
  const record = value as { action?: unknown } | null;
  return (
    isPlainObject(value) &&
    'action' in value &&
    (isActionLike(record?.action) || record?.action === null)
  );
}

function buildEntryFromStoredItem(
  item: unknown,
  index: number,
  now: number,
  quarantine: (reason: string, raw: unknown, seq?: number) => void,
): QueueEntry | null {
  let wrapper: Partial<SerializedQueueEntry> | null = null;
  let storedAction: AnyAction | null = null;

  if (isSerializedEntryLike(item) && isActionLike(item.action)) {
    wrapper = item;
    storedAction = item.action;
  } else if (isActionLike(item)) {
    storedAction = item;
  } else {
    quarantine('invalid-entry', item, index + 1);
    return null;
  }
  const action = storedAction as EnqueuedAction;

  const seq = typeof wrapper?.seq === 'number' ? wrapper.seq : index + 1;
  const station =
    wrapper && typeof wrapper.stationId === 'string' && wrapper.stationId !== ''
      ? { stationId: wrapper.stationId, stationName: wrapper.stationName }
      : resolveStation(action);

  return {
    id:
      typeof wrapper?.id === 'string' && wrapper.id !== ''
        ? wrapper.id
        : `entry-${seq}`,
    key:
      typeof wrapper?.key === 'string' && wrapper.key !== ''
        ? wrapper.key
        : resolveSigningKey(action),
    seq,
    action,
    stationId: station.stationId || DEFAULT_STATION_ID,
    stationName: station.stationName || DEFAULT_STATION_NAME,
    createdAt: typeof wrapper?.createdAt === 'number' ? wrapper.createdAt : now,
    quotaReserved: wrapper?.quotaReserved === true,
    migrated: wrapper?.migrated === true,
  };
}

/**
 * Parse a persisted queue blob into ordered entries.
 *
 * Recognizes:
 *  - the v2 envelope (`{ format, version, entries, quota }`),
 *  - bare arrays of actions/entries,
 *  - the legacy flat sequence of action ids (JSON array or delimited text).
 *
 * Any single bad row is moved to `quarantined` instead of throwing, so one
 * corrupted action can no longer block the whole string. A completely
 * unreadable blob is quarantined as a whole and yields an empty queue.
 */
export function migrateStoredSnapshot(
  raw: string | null | undefined,
  options: MigrateOptions = {},
): HydrationResult {
  const now = options.now ? options.now() : Date.now();
  const entries: QueueEntry[] = [];
  const quarantined: QuarantinedItem[] = [];
  let migratedCount = 0;
  let legacyDetected = false;

  const quarantine = (reason: string, rawItem: unknown, seq?: number) => {
    quarantined.push({
      id: `quarantine-${quarantined.length + 1}-${now}`,
      reason,
      raw: rawItem,
      at: now,
      seq,
    });
  };

  if (raw === null || raw === undefined || raw.trim() === '') {
    return { entries, quarantined, migratedCount, legacyDetected };
  }

  let parsed: unknown;
  let jsonFailed = false;
  try {
    parsed = JSON.parse(raw);
  } catch {
    jsonFailed = true;
  }

  if (!jsonFailed) {
    if (Array.isArray(parsed)) {
      const isLegacyIdList =
        parsed.length > 0 &&
        parsed.every(
          item => typeof item === 'string' || typeof item === 'number',
        );
      if (isLegacyIdList) {
        legacyDetected = true;
        parsed.forEach((id, index) => {
          entries.push(buildLegacyEntry(String(id), index, options, now));
          migratedCount += 1;
        });
      } else {
        parsed.forEach((item, index) => {
          const entry = buildEntryFromStoredItem(item, index, now, quarantine);
          if (entry) {
            entries.push(entry);
          }
        });
      }
    } else if (isPlainObject(parsed)) {
      if (Array.isArray(parsed.entries)) {
        (parsed.entries as unknown[]).forEach((item, index) => {
          const entry = buildEntryFromStoredItem(item, index, now, quarantine);
          if (entry) {
            entries.push(entry);
          }
        });
      } else if (isSerializedEntryLike(parsed) || isActionLike(parsed)) {
        const entry = buildEntryFromStoredItem(parsed, 0, now, quarantine);
        if (entry) {
          entries.push(entry);
        }
      } else {
        quarantine('unparseable-blob', parsed);
      }
    } else if (typeof parsed === 'string' || typeof parsed === 'number') {
      legacyDetected = true;
      entries.push(buildLegacyEntry(String(parsed), 0, options, now));
      migratedCount += 1;
    } else {
      quarantine('unparseable-blob', parsed);
    }
    return { entries, quarantined, migratedCount, legacyDetected };
  }

  const legacyIds = parseLegacyIdSequence(raw);
  if (legacyIds && legacyIds.length > 0) {
    legacyDetected = true;
    legacyIds.forEach((id, index) => {
      entries.push(buildLegacyEntry(id, index, options, now));
      migratedCount += 1;
    });
  } else {
    quarantine('unparseable-blob', raw);
  }
  return { entries, quarantined, migratedCount, legacyDetected };
}

/** Convert a live entry to its JSON-persistable form, or null for thunks. */
export function serializeEntry(entry: QueueEntry): SerializedQueueEntry | null {
  if (!isActionLike(entry.action)) {
    return null;
  }
  try {
    JSON.stringify(entry.action);
  } catch {
    return null;
  }
  return {
    id: entry.id,
    key: entry.key,
    seq: entry.seq,
    stationId: entry.stationId,
    stationName: entry.stationName,
    createdAt: entry.createdAt,
    quotaReserved: entry.quotaReserved,
    migrated: entry.migrated,
    action: entry.action,
  };
}
