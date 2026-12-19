import fs from "fs";
import path from "path";
import zlib from "zlib";
import { execSync } from "child_process";
import mongoose from "mongoose";
import {
  GcsObjectStorageAdapter,
  S3ObjectStorageAdapter,
} from "./objectStorage.service";

/**
 * Определяет директорию бэкапов в основном репозитории (A:/a-node_2.0/db_backups),
 * даже если сервер запущен из git worktree.
 */
export function getBackupDir(): string {
  try {
    const gitCommonDir = execSync('git rev-parse --git-common-dir', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (gitCommonDir) {
      const mainRepo = path.resolve(gitCommonDir, '..');
      return path.join(mainRepo, 'db_backups');
    }
  } catch {
    // игнорируем ошибку git
  }

  if (fs.existsSync('A:/a-node_2.0')) {
    return 'A:/a-node_2.0/db_backups';
  }
  return path.resolve(process.cwd(), 'db_backups');
}

function formatDate(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function formatDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${formatDate(date)} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

export interface BackupOptions {
  force?: boolean;
}

/**
 * Выполняет экспорт коллекций MongoDB в Extended JSON (EJSON, без потери ObjectId/Date) и коммит в изолированный git-репозиторий внутри db_backups.
 * По умолчанию запускается 1 раз в день (если сегодня уже был — пропускается).
 */
export async function runDailyBackup(options: BackupOptions = {}): Promise<boolean> {
  if (process.env.K_SERVICE || process.env.DISABLE_LOCAL_BACKUP === "true") {
    return false;
  }

  try {
    execSync("git --version", { stdio: "ignore" });
  } catch {
    return false;
  }

  const backupDir = getBackupDir();
  const markerFile = path.join(backupDir, '.last_backup');
  const todayStr = formatDate(new Date());

  if (!options.force && fs.existsSync(markerFile)) {
    try {
      const last = fs.readFileSync(markerFile, 'utf-8').trim();
      if (last === todayStr) {
        return false;
      }
    } catch {
      // при ошибке чтения маркера продолжаем
    }
  }

  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    console.warn('[backup] Подключение к MongoDB не готово для бэкапа');
    return false;
  }

  fs.mkdirSync(backupDir, { recursive: true });

  const gitDir = path.join(backupDir, '.git');
  if (!fs.existsSync(gitDir)) {
    try {
      execSync('git init', { cwd: backupDir, stdio: 'ignore' });
      execSync('git config user.name "DB Backup"', { cwd: backupDir, stdio: 'ignore' });
      execSync('git config user.email "backup@local"', { cwd: backupDir, stdio: 'ignore' });
    } catch (e) {
      console.error('[backup] Ошибка инициализации Git в db_backups:', e);
    }
  }

  console.log(`[backup] Создание дампа базы в ${backupDir}...`);

  try {
    const collections = await mongoose.connection.db.listCollections().toArray();
    for (const col of collections) {
      if (col.name.startsWith('system.')) continue;

      const docs = await mongoose.connection.db
        .collection(col.name)
        .find({})
        .sort({ _id: 1 })
        .toArray();

      if (col.name === 'users') {
        docs.forEach((u: any) => {
          delete u.token;
          delete u.refreshToken;
          delete u.refreshTokenHash;
          delete u.refreshTokenHashes;
          delete u.refreshSessions;
          delete u.tokenHash;
          delete u.password;
        });
      }

      const outPath = path.join(backupDir, `${col.name}.json`);
      fs.writeFileSync(outPath, mongoose.mongo.BSON.EJSON.stringify(docs, undefined, 2, { relaxed: false }), 'utf-8');
    }

    fs.writeFileSync(markerFile, todayStr, 'utf-8');

    if (fs.existsSync(gitDir)) {
      execSync('git add .', { cwd: backupDir, stdio: 'ignore' });
      const status = execSync('git status --porcelain', {
        cwd: backupDir,
        encoding: 'utf-8',
      }).trim();

      if (status) {
        const commitMsg = `backup: ${formatDateTime(new Date())}`;
        execSync(`git commit -m "${commitMsg}"`, {
          cwd: backupDir,
          stdio: 'ignore',
        });
        console.log(`[backup] Дамп успешно закоммичен: "${commitMsg}"`);
      } else {
        console.log('[backup] Изменений в базе нет, дамп идентичен предыдущему');
      }
    }

    return true;
  } catch (err) {
    console.error('[backup] Ошибка создания бэкапа:', err);
    return false;
  }
}

// ============================================================================
// Облачный инкрементальный бэкап (GCS / S3 / Local) + точечное восстановление
// ============================================================================

export type BackupStorageProvider = "gcs" | "s3" | "local";
export type CloudBackupType = "full" | "incremental";
export type CloudBackupMode = "auto" | CloudBackupType;

export interface BackupObjectInfo {
  key: string;
  updatedAt?: Date;
  size?: number;
}

export interface ICloudBackupStorage {
  readonly provider: BackupStorageProvider;
  readonly bucket: string;
  putObject(key: string, body: Buffer, contentType?: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  listObjects(prefix: string): Promise<BackupObjectInfo[]>;
  deleteObject(key: string): Promise<void>;
}

export interface BackupState {
  lastFullBackupAt?: string;
  lastIncrementalBackupAt?: string;
  lastBackupAt?: string;
}

export interface BackupManifest {
  type: CloudBackupType;
  createdAt: string;
  since?: string;
  collections: Record<string, number>;
}

export interface CloudBackupOptions {
  prefix?: string;
  since?: Date;
  now?: Date;
  fullRetentionDays?: number;
  incrementalRetentionHours?: number;
  force?: boolean;
}

export interface CloudBackupResult {
  ok: boolean;
  type: CloudBackupType;
  snapshotPrefix: string;
  createdAt: string;
  since?: string;
  collections: Record<string, number>;
  totalDocs: number;
  deletedRotationKeys: number;
}

export interface RotateBackupsOptions {
  prefix?: string | undefined;
  fullRetentionDays?: number | undefined;
  incrementalRetentionHours?: number | undefined;
  now?: Date | undefined;
}

export interface RestoreDeskOptions {
  sourceDeskId: string;
  targetDeskId?: string | undefined;
  userId?: string | undefined;
  targetUserId?: string | undefined;
  snapshotPrefix?: string | undefined;
  prefix?: string | undefined;
  includeDeleted?: boolean | undefined;
  createNewIds?: boolean | undefined;
  dryRun?: boolean | undefined;
}

export interface RestoreDeskResult {
  ok: boolean;
  dryRun: boolean;
  sourceDeskId: string;
  targetDeskId: string;
  restoredNodesCount: number;
  restoredBodiesCount: number;
  skippedDeletedCount: number;
  appliedSnapshots: string[];
  idMap: Record<string, string>;
}

export interface RestoreUserOptions {
  userId: string;
  targetUserId?: string | undefined;
  snapshotPrefix?: string | undefined;
  prefix?: string | undefined;
  includeDeleted?: boolean | undefined;
  dryRun?: boolean | undefined;
}

export interface RestoreUserResult {
  ok: boolean;
  dryRun: boolean;
  userId: string;
  targetUserId: string;
  restoredNodesCount: number;
  restoredBodiesCount: number;
  restoredPagesCount: number;
  skippedDeletedCount: number;
  appliedSnapshots: string[];
}

const DEFAULT_BACKUP_PREFIX = "backups";
const DEFAULT_FULL_RETENTION_DAYS = 30;
const DEFAULT_INCREMENTAL_RETENTION_HOURS = 168; // 7 дней
const FULL_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

function sanitizeUserDocs(docs: Record<string, unknown>[]): void {
  for (const u of docs) {
    delete u.token;
    delete u.refreshToken;
    delete u.refreshTokenHash;
    delete u.refreshTokenHashes;
    delete u.refreshSessions;
    delete u.tokenHash;
    delete u.password;
  }
}

function getBackupPrefix(customPrefix?: string): string {
  const raw =
    customPrefix ?? process.env.BACKUP_PREFIX ?? DEFAULT_BACKUP_PREFIX;
  return raw.replace(/^\/+|\/+$/g, "");
}

function formatSnapshotStamp(date: Date): string {
  return date.toISOString().replace(/:/g, "-").replace(/\.\d{3}Z$/, "Z");
}

function parseSnapshotStamp(stamp: string): Date | null {
  const match = stamp.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/,
  );
  if (!match) return null;
  const iso = `${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function serializeEjsonGzip(data: unknown): Buffer {
  const json = mongoose.mongo.BSON.EJSON.stringify(data, undefined, 0, {
    relaxed: false,
  });
  return zlib.gzipSync(Buffer.from(json, "utf-8"));
}

export function parseEjsonGzip<T = unknown>(buf: Buffer): T {
  const raw = zlib.gunzipSync(buf).toString("utf-8");
  return mongoose.mongo.BSON.EJSON.parse(raw, { relaxed: true }) as T;
}

/**
 * Адаптер хранения бэкапов в Google Cloud Storage (подписанные URL / JSON API).
 */
export class GcsBackupStorageAdapter implements ICloudBackupStorage {
  readonly provider: BackupStorageProvider = "gcs";
  readonly bucket: string;
  private readonly signingAdapter: GcsObjectStorageAdapter;
  private readonly baseUrl: string;

  constructor(options?: {
    bucket?: string;
    baseUrl?: string;
    signingSecret?: string;
  }) {
    this.bucket =
      options?.bucket ??
      process.env.BACKUP_BUCKET ??
      process.env.OBJECT_STORAGE_BUCKET ??
      "anodes-backups";
    this.baseUrl =
      options?.baseUrl ??
      process.env.GCS_STORAGE_ENDPOINT ??
      "https://storage.googleapis.com";
    this.signingAdapter = new GcsObjectStorageAdapter({
      bucket: this.bucket,
      baseUrl: this.baseUrl,
      ...(options?.signingSecret !== undefined
        ? { signingSecret: options.signingSecret }
        : {}),
    });
  }

  private getAuthHeaders(): Record<string, string> {
    const token =
      process.env.GCS_ACCESS_TOKEN ?? process.env.GOOGLE_ACCESS_TOKEN;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType = "application/gzip",
  ): Promise<void> {
    const signed = await this.signingAdapter.createSignedUploadUrl({
      objectKey: key,
      mimeType: contentType,
      sizeBytes: body.byteLength,
    });
    const res = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: {
        ...signed.headers,
        ...this.getAuthHeaders(),
      },
      body: new Uint8Array(body),
    });
    if (!res.ok) {
      throw new Error(
        `[backup/gcs] Ошибка загрузки ${key}: HTTP ${res.status}`,
      );
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const signed = await this.signingAdapter.createSignedDownloadUrl({
      objectKey: key,
    });
    const res = await fetch(signed.downloadUrl, {
      method: "GET",
      headers: this.getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error(`[backup/gcs] Ошибка чтения ${key}: HTTP ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async listObjects(prefix: string): Promise<BackupObjectInfo[]> {
    const url = `${this.baseUrl}/storage/v1/b/${encodeURIComponent(this.bucket)}/o?prefix=${encodeURIComponent(prefix)}`;
    const res = await fetch(url, {
      method: "GET",
      headers: this.getAuthHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      throw new Error(
        `[backup/gcs] Ошибка листинга ${prefix}: HTTP ${res.status}`,
      );
    }
    const payload = (await res.json()) as {
      items?: Array<{ name: string; updated?: string; size?: string }>;
    };
    return (payload.items ?? []).map((item) => ({
      key: item.name,
      ...(item.updated ? { updatedAt: new Date(item.updated) } : {}),
      ...(item.size !== undefined ? { size: Number(item.size) } : {}),
    }));
  }

  async deleteObject(key: string): Promise<void> {
    const encodedKey = encodeURIComponent(key);
    const url = `${this.baseUrl}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodedKey}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: this.getAuthHeaders(),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(
        `[backup/gcs] Ошибка удаления ${key}: HTTP ${res.status}`,
      );
    }
  }
}

/**
 * Адаптер хранения бэкапов в S3-совместимом хранилище.
 */
export class S3BackupStorageAdapter implements ICloudBackupStorage {
  readonly provider: BackupStorageProvider = "s3";
  readonly bucket: string;
  private readonly signingAdapter: S3ObjectStorageAdapter;
  private readonly endpoint: string;

  constructor(options?: {
    bucket?: string;
    endpoint?: string;
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  }) {
    this.bucket =
      options?.bucket ??
      process.env.BACKUP_BUCKET ??
      process.env.OBJECT_STORAGE_BUCKET ??
      "anodes-backups";
    this.endpoint =
      options?.endpoint ??
      process.env.S3_ENDPOINT ??
      "https://s3.amazonaws.com";
    this.signingAdapter = new S3ObjectStorageAdapter({
      bucket: this.bucket,
      endpoint: this.endpoint,
      ...(options?.region !== undefined ? { region: options.region } : {}),
      ...(options?.accessKeyId !== undefined
        ? { accessKeyId: options.accessKeyId }
        : {}),
      ...(options?.secretAccessKey !== undefined
        ? { secretAccessKey: options.secretAccessKey }
        : {}),
    });
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType = "application/gzip",
  ): Promise<void> {
    const signed = await this.signingAdapter.createSignedUploadUrl({
      objectKey: key,
      mimeType: contentType,
      sizeBytes: body.byteLength,
    });
    const res = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: signed.headers,
      body: new Uint8Array(body),
    });
    if (!res.ok) {
      throw new Error(`[backup/s3] Ошибка загрузки ${key}: HTTP ${res.status}`);
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const signed = await this.signingAdapter.createSignedDownloadUrl({
      objectKey: key,
    });
    const res = await fetch(signed.downloadUrl, { method: "GET" });
    if (!res.ok) {
      throw new Error(`[backup/s3] Ошибка чтения ${key}: HTTP ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async listObjects(prefix: string): Promise<BackupObjectInfo[]> {
    const url = `${this.endpoint}/${encodeURIComponent(this.bucket)}?list-type=2&prefix=${encodeURIComponent(prefix)}`;
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) {
      if (res.status === 404) return [];
      throw new Error(
        `[backup/s3] Ошибка листинга ${prefix}: HTTP ${res.status}`,
      );
    }
    const xml = await res.text();
    const keys: BackupObjectInfo[] = [];
    const regex = /<Key>([^<]+)<\/Key>/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml)) !== null) {
      if (match[1]) keys.push({ key: match[1] });
    }
    return keys;
  }

  async deleteObject(key: string): Promise<void> {
    const encodedKey = encodeURIComponent(key).replace(/%2F/g, "/");
    const url = `${this.endpoint}/${this.bucket}/${encodedKey}`;
    const res = await fetch(url, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      throw new Error(`[backup/s3] Ошибка удаления ${key}: HTTP ${res.status}`);
    }
  }
}

/**
 * Локальный файловый адаптер объектного хранилища (для dev-режима и интеграционных тестов).
 */
export class LocalBackupStorageAdapter implements ICloudBackupStorage {
  readonly provider: BackupStorageProvider = "local";
  readonly bucket: string;
  private readonly rootDir: string;

  constructor(rootDir?: string, bucket = "local-backups") {
    this.rootDir = rootDir ?? path.join(getBackupDir(), "cloud_mirror");
    this.bucket = bucket;
  }

  private resolveKeyPath(key: string): string {
    const normalized = key.replace(/^\/+/, "");
    return path.join(this.rootDir, normalized);
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    const target = this.resolveKeyPath(key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }

  async getObject(key: string): Promise<Buffer> {
    const target = this.resolveKeyPath(key);
    if (!fs.existsSync(target)) {
      throw new Error(`[backup/local] Объект не найден: ${key}`);
    }
    return fs.readFileSync(target);
  }

  async listObjects(prefix: string): Promise<BackupObjectInfo[]> {
    const normalizedPrefix = prefix.replace(/^\/+/, "");
    const results: BackupObjectInfo[] = [];
    if (!fs.existsSync(this.rootDir)) return results;

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const rel = path
            .relative(this.rootDir, full)
            .split(path.sep)
            .join("/");
          if (rel.startsWith(normalizedPrefix)) {
            const stat = fs.statSync(full);
            results.push({
              key: rel,
              updatedAt: stat.mtime,
              size: stat.size,
            });
          }
        }
      }
    };
    walk(this.rootDir);
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolveKeyPath(key);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }
}

let customBackupStorage: ICloudBackupStorage | null = null;

export function setBackupStorageAdapter(
  adapter: ICloudBackupStorage | null,
): void {
  customBackupStorage = adapter;
}

export function getBackupStorageAdapter(): ICloudBackupStorage {
  if (customBackupStorage) return customBackupStorage;
  const provider = (
    process.env.BACKUP_STORAGE_PROVIDER ??
    process.env.OBJECT_STORAGE_PROVIDER ??
    "gcs"
  ).toLowerCase();
  if (provider === "s3") return new S3BackupStorageAdapter();
  if (provider === "local") return new LocalBackupStorageAdapter();
  return new GcsBackupStorageAdapter();
}

async function readBackupState(
  storage: ICloudBackupStorage,
  prefix: string,
): Promise<BackupState> {
  const key = `${prefix}/state.json.gz`;
  try {
    const buf = await storage.getObject(key);
    return parseEjsonGzip<BackupState>(buf) ?? {};
  } catch {
    return {};
  }
}

async function writeBackupState(
  storage: ICloudBackupStorage,
  prefix: string,
  state: BackupState,
): Promise<void> {
  const key = `${prefix}/state.json.gz`;
  await storage.putObject(key, serializeEjsonGzip(state));
}

function assertDbReady(): mongoose.mongo.Db {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new Error("[backup] Подключение к MongoDB не готово");
  }
  return mongoose.connection.db;
}

function buildIncrementalFilter(
  collectionName: string,
  since: Date,
): Record<string, unknown> | null {
  if (collectionName === "Nodes" || collectionName === "nodes") {
    return { lU: { $gte: since } };
  }
  if (collectionName === "deskchanges" || collectionName === "DeskChange") {
    return { at: { $gte: since } };
  }
  if (
    collectionName === "NodeBodies" ||
    collectionName === "nodebodies" ||
    collectionName === "users" ||
    collectionName === "attachments"
  ) {
    return { updatedAt: { $gte: since } };
  }
  return {
    $or: [{ lU: { $gte: since } }, { updatedAt: { $gte: since } }],
  };
}

/**
 * Выполняет полный облачный снапшот всех коллекций в сжатом EJSON (gzip).
 */
export async function runCloudFullBackup(
  options: CloudBackupOptions = {},
): Promise<CloudBackupResult> {
  const db = assertDbReady();
  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const now = options.now ?? new Date();
  const stamp = formatSnapshotStamp(now);
  const snapshotPrefix = `${prefix}/full/${stamp}`;

  const collections = await db.listCollections().toArray();
  const counts: Record<string, number> = {};
  let totalDocs = 0;

  for (const col of collections) {
    if (col.name.startsWith("system.")) continue;
    const docs = await db
      .collection(col.name)
      .find({})
      .sort({ _id: 1 })
      .toArray();

    if (col.name === "users") {
      sanitizeUserDocs(docs as Record<string, unknown>[]);
    }

    counts[col.name] = docs.length;
    totalDocs += docs.length;

    const payload = serializeEjsonGzip(docs);
    await storage.putObject(`${snapshotPrefix}/${col.name}.ejson.gz`, payload);
  }

  const manifest: BackupManifest = {
    type: "full",
    createdAt: now.toISOString(),
    collections: counts,
  };
  await storage.putObject(
    `${snapshotPrefix}/manifest.json.gz`,
    serializeEjsonGzip(manifest),
  );

  const prevState = await readBackupState(storage, prefix);
  await writeBackupState(storage, prefix, {
    ...prevState,
    lastFullBackupAt: now.toISOString(),
    lastBackupAt: now.toISOString(),
  });

  const deletedRotationKeys = await rotateCloudBackups({
    prefix,
    fullRetentionDays: options.fullRetentionDays,
    incrementalRetentionHours: options.incrementalRetentionHours,
    now,
  });

  return {
    ok: true,
    type: "full",
    snapshotPrefix,
    createdAt: now.toISOString(),
    collections: counts,
    totalDocs,
    deletedRotationKeys,
  };
}

/**
 * Выполняет инкрементальную выгрузку изменённых документов (`lU >= lastBackupAt` + `DeskChange`).
 * Если предыдущий бэкап отсутствует, автоматически создаёт полный снапшот.
 */
export async function runCloudIncrementalBackup(
  options: CloudBackupOptions = {},
): Promise<CloudBackupResult> {
  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const state = await readBackupState(storage, prefix);

  let since = options.since;
  if (!since && state.lastBackupAt) {
    const parsed = new Date(state.lastBackupAt);
    if (!Number.isNaN(parsed.getTime())) {
      since = parsed;
    }
  }

  if (!since) {
    return await runCloudFullBackup(options);
  }

  const db = assertDbReady();
  const now = options.now ?? new Date();
  const stamp = formatSnapshotStamp(now);
  const snapshotPrefix = `${prefix}/incremental/${stamp}`;

  const collections = await db.listCollections().toArray();
  const counts: Record<string, number> = {};
  let totalDocs = 0;

  for (const col of collections) {
    if (col.name.startsWith("system.")) continue;
    const filter = buildIncrementalFilter(col.name, since);
    if (!filter) continue;

    const docs = await db
      .collection(col.name)
      .find(filter)
      .sort({ _id: 1 })
      .toArray();

    if (docs.length === 0) continue;

    if (col.name === "users") {
      sanitizeUserDocs(docs as Record<string, unknown>[]);
    }

    counts[col.name] = docs.length;
    totalDocs += docs.length;

    await storage.putObject(
      `${snapshotPrefix}/${col.name}.ejson.gz`,
      serializeEjsonGzip(docs),
    );
  }

  const manifest: BackupManifest = {
    type: "incremental",
    createdAt: now.toISOString(),
    since: since.toISOString(),
    collections: counts,
  };
  await storage.putObject(
    `${snapshotPrefix}/manifest.json.gz`,
    serializeEjsonGzip(manifest),
  );

  await writeBackupState(storage, prefix, {
    ...state,
    lastIncrementalBackupAt: now.toISOString(),
    lastBackupAt: now.toISOString(),
  });

  const deletedRotationKeys = await rotateCloudBackups({
    prefix,
    fullRetentionDays: options.fullRetentionDays,
    incrementalRetentionHours: options.incrementalRetentionHours,
    now,
  });

  return {
    ok: true,
    type: "incremental",
    snapshotPrefix,
    createdAt: now.toISOString(),
    since: since.toISOString(),
    collections: counts,
    totalDocs,
    deletedRotationKeys,
  };
}

/**
 * Единая точка входа для cron-триггера: выбирает full (раз в 24ч) или incremental (каждый час).
 */
export async function runCloudBackup(
  options: CloudBackupOptions & { mode?: CloudBackupMode } = {},
): Promise<CloudBackupResult> {
  const mode = options.mode ?? "auto";
  if (mode === "full") {
    return await runCloudFullBackup(options);
  }
  if (mode === "incremental") {
    return await runCloudIncrementalBackup(options);
  }

  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const state = await readBackupState(storage, prefix);
  const now = options.now ?? new Date();

  const lastFullMs = state.lastFullBackupAt
    ? new Date(state.lastFullBackupAt).getTime()
    : 0;
  const needFull =
    Boolean(options.force) ||
    !lastFullMs ||
    !Number.isFinite(lastFullMs) ||
    now.getTime() - lastFullMs >= FULL_BACKUP_INTERVAL_MS;

  return needFull
    ? await runCloudFullBackup({ ...options, now })
    : await runCloudIncrementalBackup({ ...options, now });
}

/**
 * Удаляет устаревшие полные и инкрементальные снапшоты из облачного бакета.
 */
export async function rotateCloudBackups(
  options: RotateBackupsOptions = {},
): Promise<number> {
  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const now = options.now ?? new Date();

  const fullDays =
    options.fullRetentionDays ??
    Number(process.env.BACKUP_FULL_RETENTION_DAYS || DEFAULT_FULL_RETENTION_DAYS);
  const incHours =
    options.incrementalRetentionHours ??
    Number(
      process.env.BACKUP_INCREMENTAL_RETENTION_HOURS ||
        DEFAULT_INCREMENTAL_RETENTION_HOURS,
    );

  const fullCutoffMs = now.getTime() - Math.max(1, fullDays) * 24 * 60 * 60 * 1000;
  const incCutoffMs = now.getTime() - Math.max(1, incHours) * 60 * 60 * 1000;

  let deletedCount = 0;

  const fullObjects = await storage.listObjects(`${prefix}/full/`);
  for (const obj of fullObjects) {
    const rel = obj.key.slice(`${prefix}/full/`.length);
    const stamp = rel.split("/")[0];
    const ts = stamp ? parseSnapshotStamp(stamp) : null;
    if (ts && ts.getTime() < fullCutoffMs) {
      await storage.deleteObject(obj.key);
      deletedCount++;
    }
  }

  const incObjects = await storage.listObjects(`${prefix}/incremental/`);
  for (const obj of incObjects) {
    const rel = obj.key.slice(`${prefix}/incremental/`.length);
    const stamp = rel.split("/")[0];
    const ts = stamp ? parseSnapshotStamp(stamp) : null;
    if (ts && ts.getTime() < incCutoffMs) {
      await storage.deleteObject(obj.key);
      deletedCount++;
    }
  }

  return deletedCount;
}

// ============================================================================
// Точечное восстановление (restoreDesk / restoreUser)
// ============================================================================

interface SnapshotFolder {
  type: CloudBackupType;
  stamp: string;
  tsMs: number;
  prefix: string;
}

async function resolveSnapshotChain(
  storage: ICloudBackupStorage,
  prefix: string,
  explicitSnapshotPrefix?: string,
): Promise<SnapshotFolder[]> {
  if (explicitSnapshotPrefix) {
    const clean = explicitSnapshotPrefix.replace(/\/+$/, "");
    const type: CloudBackupType = clean.includes("/incremental/")
      ? "incremental"
      : "full";
    const stamp = clean.split("/").pop() ?? "";
    const ts = parseSnapshotStamp(stamp);
    return [
      {
        type,
        stamp,
        tsMs: ts ? ts.getTime() : 0,
        prefix: clean,
      },
    ];
  }

  const fullObjs = await storage.listObjects(`${prefix}/full/`);
  const fullMap = new Map<string, SnapshotFolder>();
  for (const obj of fullObjs) {
    const rel = obj.key.slice(`${prefix}/full/`.length);
    const stamp = rel.split("/")[0];
    if (!stamp) continue;
    const ts = parseSnapshotStamp(stamp);
    if (!ts) continue;
    if (!fullMap.has(stamp)) {
      fullMap.set(stamp, {
        type: "full",
        stamp,
        tsMs: ts.getTime(),
        prefix: `${prefix}/full/${stamp}`,
      });
    }
  }

  const fullList = Array.from(fullMap.values()).sort((a, b) => a.tsMs - b.tsMs);
  const latestFull = fullList[fullList.length - 1];

  const incObjs = await storage.listObjects(`${prefix}/incremental/`);
  const incMap = new Map<string, SnapshotFolder>();
  for (const obj of incObjs) {
    const rel = obj.key.slice(`${prefix}/incremental/`.length);
    const stamp = rel.split("/")[0];
    if (!stamp) continue;
    const ts = parseSnapshotStamp(stamp);
    if (!ts) continue;
    if (latestFull && ts.getTime() < latestFull.tsMs) continue;
    if (!incMap.has(stamp)) {
      incMap.set(stamp, {
        type: "incremental",
        stamp,
        tsMs: ts.getTime(),
        prefix: `${prefix}/incremental/${stamp}`,
      });
    }
  }

  const incList = Array.from(incMap.values()).sort((a, b) => a.tsMs - b.tsMs);
  return latestFull ? [latestFull, ...incList] : incList;
}

async function tryReadSnapshotCollection(
  storage: ICloudBackupStorage,
  snapshotPrefix: string,
  candidates: string[],
): Promise<Record<string, unknown>[]> {
  for (const name of candidates) {
    try {
      const buf = await storage.getObject(`${snapshotPrefix}/${name}.ejson.gz`);
      const parsed = parseEjsonGzip<Record<string, unknown>[]>(buf);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // коллекция может отсутствовать в конкретном инкременте
    }
  }
  return [];
}

function getIdString(val: unknown): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (val instanceof mongoose.Types.ObjectId) return val.toHexString();
  if (typeof (val as { toHexString?: () => string }).toHexString === "function") {
    return (val as { toHexString: () => string }).toHexString();
  }
  return String(val);
}

function getTimeMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) return val.getTime();
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

async function upsertRestoredDocs(
  collectionName: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  if (docs.length === 0) return;
  const db = assertDbReady();
  const ops = docs.map((doc) => ({
    replaceOne: {
      filter: { _id: doc._id as mongoose.Types.ObjectId },
      replacement: doc,
      upsert: true,
    },
  }));
  await db.collection(collectionName).bulkWrite(ops, { ordered: false });
}

/**
 * Точечное восстановление одной доски (в исходную или в новую/отдельную доску)
 * без перезаписи данных остальных пользователей.
 */
export async function restoreDesk(
  options: RestoreDeskOptions,
): Promise<RestoreDeskResult> {
  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const chain = await resolveSnapshotChain(
    storage,
    prefix,
    options.snapshotPrefix,
  );
  if (chain.length === 0) {
    throw new Error("[backup] Не найдено ни одного облачного снапшота");
  }

  const sourceDeskId = options.sourceDeskId;
  const targetDeskId = options.targetDeskId ?? sourceDeskId;
  const isRemappingDesk = targetDeskId !== sourceDeskId;
  const shouldCreateNewIds = options.createNewIds ?? isRemappingDesk;

  const nodeMap = new Map<string, Record<string, unknown>>();
  const bodyByNodeId = new Map<string, Record<string, unknown>>();
  const latestChangeByNodeId = new Map<string, { op: string; atMs: number }>();

  const scopedDeskKey =
    sourceDeskId === "root" && options.userId
      ? `root:${options.userId}`
      : sourceDeskId;

  for (const snap of chain) {
    const nodes = await tryReadSnapshotCollection(storage, snap.prefix, [
      "Nodes",
      "nodes",
    ]);
    for (const doc of nodes) {
      const idStr = getIdString(doc._id);
      if (!idStr) continue;
      const pIStr = doc.pI ? getIdString(doc.pI) : "root";
      const uiStr = doc.UI ? getIdString(doc.UI) : "";

      const matchesSource =
        sourceDeskId === "root"
          ? pIStr === "root" && (!options.userId || uiStr === options.userId)
          : pIStr === sourceDeskId;

      if (matchesSource) {
        nodeMap.set(idStr, doc);
      } else if (nodeMap.has(idStr)) {
        nodeMap.delete(idStr);
      }
    }

    const bodies = await tryReadSnapshotCollection(storage, snap.prefix, [
      "NodeBodies",
      "nodebodies",
    ]);
    for (const body of bodies) {
      const nId = getIdString(body.nodeId);
      if (nId) bodyByNodeId.set(nId, body);
    }

    const changes = await tryReadSnapshotCollection(storage, snap.prefix, [
      "deskchanges",
      "DeskChange",
    ]);
    for (const ch of changes) {
      const chDesk = typeof ch.deskId === "string" ? ch.deskId : "";
      if (chDesk !== scopedDeskKey && chDesk !== sourceDeskId) continue;
      const nId = getIdString(ch.nodeId);
      if (!nId) continue;
      const atMs = getTimeMs(ch.at);
      const prev = latestChangeByNodeId.get(nId);
      if (!prev || atMs >= prev.atMs) {
        latestChangeByNodeId.set(nId, {
          op: typeof ch.op === "string" ? ch.op : "delete",
          atMs,
        });
      }
    }
  }

  let skippedDeletedCount = 0;
  const activeNodes: Record<string, unknown>[] = [];
  for (const [idStr, doc] of nodeMap.entries()) {
    const ch = latestChangeByNodeId.get(idStr);
    const lUMs = getTimeMs(doc.lU);
    if (!options.includeDeleted && ch && ch.atMs >= lUMs) {
      skippedDeletedCount++;
      continue;
    }
    activeNodes.push(doc);
  }

  const idRemap = new Map<string, mongoose.Types.ObjectId>();
  if (shouldCreateNewIds) {
    for (const doc of activeNodes) {
      idRemap.set(getIdString(doc._id), new mongoose.Types.ObjectId());
    }
  }

  const effectiveTargetUserId = options.targetUserId ?? options.userId;
  const targetUserObjId =
    effectiveTargetUserId && mongoose.Types.ObjectId.isValid(effectiveTargetUserId)
      ? new mongoose.Types.ObjectId(effectiveTargetUserId)
      : undefined;
  const targetDeskObjId =
    targetDeskId !== "root" && mongoose.Types.ObjectId.isValid(targetDeskId)
      ? new mongoose.Types.ObjectId(targetDeskId)
      : null;

  const restoredNodes: Record<string, unknown>[] = [];
  const restoredBodies: Record<string, unknown>[] = [];
  const idMapRecord: Record<string, string> = {};

  for (const rawDoc of activeNodes) {
    const oldId = getIdString(rawDoc._id);
    const nextIdObj = idRemap.get(oldId) ?? rawDoc._id;
    const nextIdStr = getIdString(nextIdObj);
    idMapRecord[oldId] = nextIdStr;

    const doc: Record<string, unknown> = { ...rawDoc, _id: nextIdObj };

    if (isRemappingDesk) {
      doc.pI = targetDeskObjId;
    }
    if (targetUserObjId) {
      doc.UI = targetUserObjId;
    }
    if (shouldCreateNewIds && doc.c) {
      const oldCloneRef = getIdString(doc.c);
      const remappedClone = idRemap.get(oldCloneRef);
      if (remappedClone) {
        doc.c = remappedClone;
      }
    }

    restoredNodes.push(doc);

    const bodyDoc = bodyByNodeId.get(oldId);
    if (bodyDoc) {
      restoredBodies.push({
        ...bodyDoc,
        _id: shouldCreateNewIds ? new mongoose.Types.ObjectId() : bodyDoc._id,
        nodeId: nextIdObj,
        ...(targetUserObjId ? { UI: targetUserObjId } : {}),
      });
    }
  }

  if (!options.dryRun) {
    await upsertRestoredDocs("Nodes", restoredNodes);
    await upsertRestoredDocs("NodeBodies", restoredBodies);
  }

  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    sourceDeskId,
    targetDeskId,
    restoredNodesCount: restoredNodes.length,
    restoredBodiesCount: restoredBodies.length,
    skippedDeletedCount,
    appliedSnapshots: chain.map((s) => s.prefix),
    idMap: idMapRecord,
  };
}

/**
 * Точечное восстановление всех досок и нод конкретного пользователя
 * без затрагивания данных остальных пользователей.
 */
export async function restoreUser(
  options: RestoreUserOptions,
): Promise<RestoreUserResult> {
  const storage = getBackupStorageAdapter();
  const prefix = getBackupPrefix(options.prefix);
  const chain = await resolveSnapshotChain(
    storage,
    prefix,
    options.snapshotPrefix,
  );
  if (chain.length === 0) {
    throw new Error("[backup] Не найдено ни одного облачного снапшота");
  }

  const userId = options.userId;
  const targetUserId = options.targetUserId ?? userId;
  const targetUserObjId = mongoose.Types.ObjectId.isValid(targetUserId)
    ? new mongoose.Types.ObjectId(targetUserId)
    : undefined;

  const allNodesMap = new Map<string, Record<string, unknown>>();
  const bodyByNodeId = new Map<string, Record<string, unknown>>();
  const latestChangeByNodeId = new Map<string, { op: string; atMs: number }>();

  for (const snap of chain) {
    const nodes = await tryReadSnapshotCollection(storage, snap.prefix, [
      "Nodes",
      "nodes",
    ]);
    for (const doc of nodes) {
      const idStr = getIdString(doc._id);
      if (idStr) allNodesMap.set(idStr, doc);
    }

    const bodies = await tryReadSnapshotCollection(storage, snap.prefix, [
      "NodeBodies",
      "nodebodies",
    ]);
    for (const body of bodies) {
      const nId = getIdString(body.nodeId);
      if (nId) bodyByNodeId.set(nId, body);
    }

    const changes = await tryReadSnapshotCollection(storage, snap.prefix, [
      "deskchanges",
      "DeskChange",
    ]);
    for (const ch of changes) {
      const nId = getIdString(ch.nodeId);
      if (!nId) continue;
      const atMs = getTimeMs(ch.at);
      const prev = latestChangeByNodeId.get(nId);
      if (!prev || atMs >= prev.atMs) {
        latestChangeByNodeId.set(nId, {
          op: typeof ch.op === "string" ? ch.op : "delete",
          atMs,
        });
      }
    }
  }

  // Находим все страницы пользователя (T === 4 и UI === userId)
  const ownedPageIds = new Set<string>();
  for (const doc of allNodesMap.values()) {
    if (Number(doc.T) === 4 && getIdString(doc.UI) === userId) {
      ownedPageIds.add(getIdString(doc._id));
    }
  }

  let skippedDeletedCount = 0;
  const restoredNodes: Record<string, unknown>[] = [];
  const restoredBodies: Record<string, unknown>[] = [];

  for (const [idStr, rawDoc] of allNodesMap.entries()) {
    const uiStr = getIdString(rawDoc.UI);
    const pIStr = rawDoc.pI ? getIdString(rawDoc.pI) : "";
    const belongsToUser =
      uiStr === userId || (pIStr !== "" && ownedPageIds.has(pIStr));
    if (!belongsToUser) continue;

    const ch = latestChangeByNodeId.get(idStr);
    const lUMs = getTimeMs(rawDoc.lU);
    if (!options.includeDeleted && ch && ch.atMs >= lUMs) {
      skippedDeletedCount++;
      continue;
    }

    const doc: Record<string, unknown> =
      targetUserId !== userId && targetUserObjId
        ? { ...rawDoc, UI: targetUserObjId }
        : rawDoc;
    restoredNodes.push(doc);

    const bodyDoc = bodyByNodeId.get(idStr);
    if (bodyDoc) {
      restoredBodies.push(
        targetUserId !== userId && targetUserObjId
          ? { ...bodyDoc, UI: targetUserObjId }
          : bodyDoc,
      );
    }
  }

  if (!options.dryRun) {
    await upsertRestoredDocs("Nodes", restoredNodes);
    await upsertRestoredDocs("NodeBodies", restoredBodies);
  }

  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    userId,
    targetUserId,
    restoredNodesCount: restoredNodes.length,
    restoredBodiesCount: restoredBodies.length,
    restoredPagesCount: ownedPageIds.size,
    skippedDeletedCount,
    appliedSnapshots: chain.map((s) => s.prefix),
  };
}

