export function compareSemver(a: string, b: string): number;

export function bumpVersionFiles(root: string, newVersion: string): {
  oldVersion: string;
  newVersion: string;
  files: string[];
};

export function parseLatestYml(content: string): {
  version: string;
  size: number;
  sha512: string;
};

export function verifyArtifactSha512(
  filePath: string,
  expectedSize: number,
  expectedSha512: string
): Promise<{
  ok: boolean;
  actualSize: number;
  expectedSize?: number;
  actualSha512?: string;
  expectedSha512?: string;
  reason?: string;
}>;

export function atomicPromoteDownloads(downloadsDir: string, version: string): Promise<{
  version: string;
  size: number;
  sha512: string;
  ymlFinal: string;
  exeFinal: string;
}>;
