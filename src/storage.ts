import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

/**
 * Where BookingService keeps its state. load() is synchronous (S3 is read once before the service starts),
 * save() is called after every change with the whole state.
 */
export interface Storage {
  /** Shown in the startup log. */
  readonly label: string;
  /** The saved state, or undefined when nothing has been saved yet. */
  load(): unknown;
  save(state: unknown): void;
  /** Resolves once every save has been written (S3 writes run in the background). */
  flush(): Promise<void>;
}

/** A JSON file on disk, written atomically (tmp + rename). */
export class FileStorage implements Storage {
  constructor(readonly file: string) {}

  get label() {
    return this.file;
  }

  load(): unknown {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : undefined;
  }

  save(state: unknown) {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, this.file);
  }

  async flush() {}
}

/** The part of S3Client used here, so tests can pass a fake. */
export interface S3Like {
  send(command: GetObjectCommand | PutObjectCommand): Promise<any>;
}

/**
 * One JSON object in S3. init() downloads it before the service starts; save() returns at once and
 * uploads in the background, one PUT at a time, always the latest state (saves made during an upload
 * are merged into the next one). A failed upload is retried until it succeeds or a newer save replaces it.
 * Only one server may use the object: two would overwrite each other's bookings.
 */
export class S3Storage implements Storage {
  private data: unknown;
  private pending?: string;
  private writing?: Promise<void>;

  constructor(
    readonly bucket: string,
    readonly key: string,
    private readonly client: S3Like = new S3Client({}),
    private readonly retryMs = 2000,
  ) {}

  get label() {
    return `s3://${this.bucket}/${this.key}`;
  }

  async init() {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key }));
      this.data = JSON.parse(await res.Body.transformToString());
    } catch (error: any) {
      if (error?.name !== "NoSuchKey" && error?.$metadata?.httpStatusCode !== 404) throw error;
      this.data = undefined;
    }
  }

  load(): unknown {
    return this.data;
  }

  save(state: unknown) {
    this.pending = JSON.stringify(state);
    this.writing ??= this.drain();
  }

  flush(): Promise<void> {
    return this.writing ?? Promise.resolve();
  }

  private async drain() {
    while (this.pending !== undefined) {
      const body = this.pending;
      this.pending = undefined;
      try {
        await this.client.send(
          new PutObjectCommand({ Bucket: this.bucket, Key: this.key, Body: body, ContentType: "application/json" }),
        );
      } catch (error) {
        console.error(`Saving to ${this.label} failed, retrying:`, error instanceof Error ? error.message : error);
        this.pending ??= body;
        await new Promise((r) => setTimeout(r, this.retryMs));
      }
    }
    this.writing = undefined;
  }
}
