export function receiptPath(installDir: string): string;
export function modelDirectory(installDir: string): string;
export function weightSource(directory: string, name: string): string;
export function fingerprint(file: string, expected: { size: number; sha256: string }): string;
export function checkInventory(directory: string): void;
export function verifiedWeights(installDir: string, directory: string): boolean;
