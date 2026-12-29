import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, access, constants } from "node:fs/promises";
import path from "node:path";

/** Mapa s podatki: na Railway trajni disk (DATA_DIR=/data), lokalno ./data. */
export const DATA_DIR = path.resolve(
  process.env.DATA_DIR || process.env.ALERTS_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.resolve(process.cwd(), "data"),
);

export function dataFile(name: string): string {
  return path.join(DATA_DIR, name);
}

/** Prebere JSON. Manjkajoča datoteka vrne null; poškodovana datoteka vrže napako, da je ne prepišemo. */
export async function readJson<T>(file: string): Promise<T | null> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("Datoteke " + path.basename(file) + " ni mogoče prebrati.");
  }
}

/** Atomski zapis: začasna datoteka, fsync, preimenovanje. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomBytes(6).toString("hex") + ".tmp";
  try {
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(data, null, 2), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

/** Zaporedna vrsta za spremembe ene datoteke. */
export function createLock() {
  let queue: Promise<unknown> = Promise.resolve();
  return function locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
}

export async function checkStorage(): Promise<void> {
  const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (process.env.RAILWAY_ENVIRONMENT_ID && process.env.DATA_DIR && (!mount || path.resolve(mount) !== DATA_DIR)) {
    throw new Error("DATA_DIR ni na trajnem disku Railway.");
  }
  await mkdir(DATA_DIR, { recursive: true });
  await access(DATA_DIR, constants.W_OK);
  console.log("[shramba] podatki v " + DATA_DIR + (mount ? " (trajni disk)" : " (lokalna mapa)"));
}
