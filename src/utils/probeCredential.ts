let probeCredentialCounter = 0;
let latestProbeCredential: string | null = null;

export function createProbeCredential(): string {
  probeCredentialCounter += 1;
  latestProbeCredential = `probe-${probeCredentialCounter}`;
  return latestProbeCredential;
}

export function getLatestProbeCredential(): string | null {
  return latestProbeCredential;
}

export function isLatestProbeCredential(credential: string): boolean {
  return credential === latestProbeCredential;
}

export function setLatestProbeCredential(credential: string) {
  latestProbeCredential = credential;
}

export function invalidateProbeCredential() {
  latestProbeCredential = null;
}
