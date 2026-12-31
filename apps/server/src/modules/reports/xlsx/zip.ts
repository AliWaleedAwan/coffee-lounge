/**
 * The ZIP container of an Excel file, read and written with Node's own zlib. Parts that are
 * not changed keep their compressed bytes, so the rest of a workbook stays exactly as it was.
 */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

interface Entry {
  method: number;
  crc: number;
  size: number;
  data: Buffer;
}

/** More than any month file needs; stops a damaged or hostile file from filling the memory. */
const MAX_PART = 100 * 1024 * 1024;
const DOS_DATE = 0x0021; // 1 January 1980: the same content always makes the same file

export class ZipFile {
  private readonly entries = new Map<string, Entry>();

  static read(file: Buffer): ZipFile {
    const zip = new ZipFile();
    let end = file.length - 22;
    while (end >= 0 && file.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('not a zip file');
    const count = file.readUInt16LE(end + 10);
    let at = file.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      if (file.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip directory');
      const flags = file.readUInt16LE(at + 8);
      const method = file.readUInt16LE(at + 10);
      const packed = file.readUInt32LE(at + 20);
      const size = file.readUInt32LE(at + 24);
      const nameLength = file.readUInt16LE(at + 28);
      const skip = nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
      const local = file.readUInt32LE(at + 42);
      const name = file.toString('utf8', at + 46, at + 46 + nameLength);
      if ((flags & 1) !== 0 || (method !== 0 && method !== 8) || size > MAX_PART)
        throw new Error(`cannot read ${name}`);
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
      const data = file.subarray(start, start + packed);
      if (data.length !== packed) throw new Error(`${name} is cut short`);
      if (!name.endsWith('/'))
        zip.entries.set(name, { method, crc: file.readUInt32LE(at + 16), size, data });
      at += 46 + skip;
    }
    return zip;
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  text(name: string): string {
    const e = this.entries.get(name);
    if (!e) throw new Error(`${name} is missing`);
    const raw = e.method === 0 ? e.data : inflateRawSync(e.data, { maxOutputLength: MAX_PART });
    if (raw.length !== e.size || crc32(raw) !== e.crc) throw new Error(`${name} is damaged`);
    return raw.toString('utf8').replace(/^\uFEFF/, '');
  }

  set(name: string, text: string): void {
    const raw = Buffer.from(text, 'utf8');
    this.entries.set(name, {
      method: 8,
      crc: crc32(raw),
      size: raw.length,
      data: deflateRawSync(raw),
    });
  }

  delete(name: string): void {
    this.entries.delete(name);
  }

  write(): Buffer {
    const parts: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const [name, e] of this.entries) {
      const label = Buffer.from(name, 'utf8');
      // The fields a local header and a directory entry share.
      const shared = Buffer.alloc(26);
      shared.writeUInt16LE(20, 0);
      shared.writeUInt16LE(0x0800, 2); // names are UTF-8
      shared.writeUInt16LE(e.method, 4);
      shared.writeUInt16LE(DOS_DATE, 8);
      shared.writeUInt32LE(e.crc, 10);
      shared.writeUInt32LE(e.data.length, 14);
      shared.writeUInt32LE(e.size, 18);
      shared.writeUInt16LE(label.length, 22);
      parts.push(Buffer.from([0x50, 0x4b, 3, 4]), shared, label, e.data);
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(offset, 10);
      directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), shared, tail, label);
      offset += 30 + label.length + e.data.length;
    }
    const list = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.size, 8);
    end.writeUInt16LE(this.entries.size, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, list, end]);
  }
}
