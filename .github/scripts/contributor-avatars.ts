import { readFile, writeFile } from 'node:fs/promises';

type Contributor = { type: string; id: number; login: string; contributions: number };

async function fetchAvatar(id: number): Promise<Buffer> {
  // Keep credentials and API-provided URLs out of the image requests.
  const url = `https://avatars.githubusercontent.com/u/${id}?s=96&v=4`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`Avatar ${id} returned HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
}

function imageUri(data: Buffer): string {
  let format: string;
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') format = 'jpeg';
  else if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') format = 'png';
  else if (data.toString('ascii', 0, 4) === 'GIF8') format = 'gif';
  else if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') format = 'webp';
  else throw new Error('Expected a raster avatar');
  return `data:image/${format};base64,${data.toString('base64')}`;
}

export async function renderContributors(pages: Contributor[][], loadAvatar = fetchAvatar): Promise<string> {
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error('Invalid contributor pages');
  const users = new Map<number, Contributor>();
  for (const user of pages.flat()) {
    if (user.type !== 'User') continue;
    if (!Number.isSafeInteger(user.id) || user.id < 1 || typeof user.login !== 'string' ||
        !/^[a-zA-Z0-9_-]+$/.test(user.login) || !Number.isSafeInteger(user.contributions)) {
      throw new Error('Invalid GitHub contributor');
    }
    users.set(user.id, user);
  }
  if (!users.size) throw new Error('Refusing to replace the gallery with an empty list');
  const sorted = [...users.values()].sort((a, b) => b.contributions - a.contributions || a.id - b.id);

  const columns = Math.min(13, sorted.length);
  const rows = Math.ceil(sorted.length / columns);
  const width = columns * 64 - 8;
  const height = rows * 64 - 8;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '<title>OpenTV contributors</title>',
    '<defs><clipPath id="avatar"><circle cx="28" cy="28" r="28"/></clipPath></defs>',
  ];
  // Embed the images so GitHub can display the SVG without external requests.
  for (let start = 0; start < sorted.length; start += 6) {
    const batch = sorted.slice(start, start + 6);
    svg.push(...await Promise.all(batch.map(async ({ id, login }, offset) => {
      const index = start + offset;
      const x = (index % columns) * 64;
      const y = Math.floor(index / columns) * 64;
      const uri = imageUri(await loadAvatar(id));
      return `<g transform="translate(${x} ${y})"><title>${login}</title><image width="56" height="56" clip-path="url(#avatar)" xlink:href="${uri}"/></g>`;
    })));
  }
  return [...svg, '</svg>', ''].join('\n');
}

if (import.meta.main) {
  const pages = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const svg = await renderContributors(pages);
  await writeFile(process.argv[3], svg);
}
