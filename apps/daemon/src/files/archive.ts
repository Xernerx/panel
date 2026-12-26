import zlib from 'node:zlib';

export interface ArchiveEntry {
	path: string;
	kind: 'file' | 'directory';
	content?: Buffer;
	mode?: number;
	mtimeMs?: number;
}

const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB safety ceiling

export class ArchiveSecurityError extends Error {
	public readonly statusCode: number;
	constructor(message: string, statusCode = 403) {
		super(message);
		this.statusCode = statusCode;
	}
}

export function sanitizeArchiveEntryPath(rawPath: string, blockedSegments: Set<string>): string | null {
	if (rawPath.includes('\0')) {
		throw new ArchiveSecurityError('Archive entry contains invalid null byte');
	}
	let normalized = rawPath.replace(/\\/g, '/');
	// Reject Windows drive letters like C:/foo
	if (/^[a-zA-Z]:/.test(normalized)) {
		throw new ArchiveSecurityError(`Archive entry "${rawPath}" uses an absolute drive path`);
	}
	if (normalized.startsWith('/')) {
		throw new ArchiveSecurityError(`Archive entry "${rawPath}" uses an absolute path`);
	}
	// Strip benign leading "./"
	while (normalized.startsWith('./')) {
		normalized = normalized.slice(2);
	}
	normalized = normalized.replace(/\/+$/, '');
	if (!normalized || normalized === '.') {
		return null;
	}

	const segments = normalized.split('/').filter(Boolean);
	for (const seg of segments) {
		if (seg === '..' || seg === '.') {
			throw new ArchiveSecurityError(`Archive entry "${rawPath}" attempts path traversal`);
		}
		if (blockedSegments.has(seg.toLowerCase())) {
			throw new ArchiveSecurityError(`Archive entry "${rawPath}" targets restricted file "${seg}"`);
		}
	}
	if (segments[0] === '.git' && segments[1] === 'config') {
		throw new ArchiveSecurityError('Archive entry cannot overwrite .git/config');
	}
	return segments.join('/');
}

function parseOctal(buf: Buffer, start: number, length: number): number {
	const raw = buf
		.subarray(start, start + length)
		.toString('ascii')
		.replace(/\0.*$/, '')
		.trim();
	if (!raw) return 0;
	const parsed = Number.parseInt(raw, 8);
	return Number.isFinite(parsed) ? parsed : 0;
}

function parsePaxPath(data: Buffer): string | undefined {
	const text = data.toString('utf8');
	let idx = 0;
	while (idx < text.length) {
		const space = text.indexOf(' ', idx);
		if (space < 0) break;
		const len = Number.parseInt(text.slice(idx, space), 10);
		if (!Number.isFinite(len) || len <= 0) break;
		const record = text.slice(space + 1, idx + len).replace(/\n$/, '');
		const eq = record.indexOf('=');
		if (eq > 0 && record.slice(0, eq) === 'path') {
			return record.slice(eq + 1);
		}
		idx += len;
	}
	return undefined;
}

export function parseTarArchive(tarBuf: Buffer, blockedSegments: Set<string>): ArchiveEntry[] {
	const entries: ArchiveEntry[] = [];
	let totalBytes = 0;
	let offset = 0;
	let pendingLongName: string | undefined;
	let pendingPaxPath: string | undefined;

	while (offset + 512 <= tarBuf.length) {
		const header = tarBuf.subarray(offset, offset + 512);
		// Two consecutive zero blocks mark end-of-archive
		let allZero = true;
		for (let i = 0; i < 512; i += 1) {
			if (header[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) break;

		const nameRaw = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
		const prefixRaw = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
		const mode = parseOctal(header, 100, 8) || 0o644;
		const size = parseOctal(header, 124, 12);
		const mtimeSec = parseOctal(header, 136, 12);
		const typeFlag = header.subarray(156, 157).toString('ascii');

		offset += 512;
		const dataStart = offset;
		const dataEnd = dataStart + size;
		if (dataEnd > tarBuf.length) {
			throw new ArchiveSecurityError('Corrupt or truncated tar archive', 400);
		}
		const payload = tarBuf.subarray(dataStart, dataEnd);
		const paddedSize = Math.ceil(size / 512) * 512;
		offset = dataStart + paddedSize;

		if (typeFlag === 'L') {
			pendingLongName = payload.toString('utf8').replace(/\0+$/, '');
			continue;
		}
		if (typeFlag === 'x') {
			pendingPaxPath = parsePaxPath(payload);
			continue;
		}
		if (typeFlag === 'g') {
			continue;
		}

		const combinedName = pendingPaxPath ?? pendingLongName ?? (prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw);
		pendingLongName = undefined;
		pendingPaxPath = undefined;

		if (typeFlag === '2' || typeFlag === '1') {
			throw new ArchiveSecurityError(`Symlinks and hardlinks are not allowed in uploaded archives ("${combinedName}")`);
		}

		const safePath = sanitizeArchiveEntryPath(combinedName, blockedSegments);
		if (!safePath) continue;

		if (entries.length >= MAX_ARCHIVE_ENTRIES) {
			throw new ArchiveSecurityError('Archive exceeds maximum allowed entry count', 400);
		}

		if (typeFlag === '5') {
			entries.push({ path: safePath, kind: 'directory', mode: mode || 0o755, mtimeMs: mtimeSec * 1000 });
		} else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
			totalBytes += payload.length;
			if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
				throw new ArchiveSecurityError('Archive exceeds maximum allowed uncompressed size', 400);
			}
			entries.push({
				path: safePath,
				kind: 'file',
				content: Buffer.from(payload),
				mode: mode || 0o644,
				mtimeMs: mtimeSec * 1000,
			});
		}
	}

	return entries;
}

export function parseZipArchive(zipBuf: Buffer, blockedSegments: Set<string>): ArchiveEntry[] {
	// Locate End of Central Directory (EOCD) signature 0x06054b50 from end of buffer
	const minEocdOffset = Math.max(0, zipBuf.length - 65557);
	let eocdOffset = -1;
	for (let i = zipBuf.length - 22; i >= minEocdOffset; i -= 1) {
		if (zipBuf.readUInt32LE(i) === 0x06054b50) {
			eocdOffset = i;
			break;
		}
	}
	if (eocdOffset < 0) {
		throw new ArchiveSecurityError('Invalid ZIP archive (missing End of Central Directory)', 400);
	}

	const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
	const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

	if (totalEntries > MAX_ARCHIVE_ENTRIES) {
		throw new ArchiveSecurityError('Archive exceeds maximum allowed entry count', 400);
	}

	const entries: ArchiveEntry[] = [];
	let totalBytes = 0;
	let cursor = cdOffset;

	for (let i = 0; i < totalEntries; i += 1) {
		if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
			throw new ArchiveSecurityError('Corrupt ZIP central directory', 400);
		}
		const compressionMethod = zipBuf.readUInt16LE(cursor + 10);
		const compressedSize = zipBuf.readUInt32LE(cursor + 20);
		const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
		const fileNameLen = zipBuf.readUInt16LE(cursor + 28);
		const extraLen = zipBuf.readUInt16LE(cursor + 30);
		const commentLen = zipBuf.readUInt16LE(cursor + 32);
		const externalAttr = zipBuf.readUInt32LE(cursor + 38);
		const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

		const fileName = zipBuf.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8');
		cursor += 46 + fileNameLen + extraLen + commentLen;

		// Reject Unix symlinks encoded in external attributes
		const unixMode = (externalAttr >>> 16) & 0o170000;
		if (unixMode === 0o120000) {
			throw new ArchiveSecurityError(`Symlinks are not allowed in uploaded archives ("${fileName}")`);
		}

		const isDir = fileName.endsWith('/') || unixMode === 0o040000;
		const safePath = sanitizeArchiveEntryPath(fileName, blockedSegments);
		if (!safePath) continue;

		if (isDir) {
			entries.push({ path: safePath, kind: 'directory', mode: 0o755 });
			continue;
		}

		totalBytes += uncompressedSize;
		if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
			throw new ArchiveSecurityError('Archive exceeds maximum allowed uncompressed size', 400);
		}

		if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
			throw new ArchiveSecurityError(`Corrupt ZIP local header for "${fileName}"`, 400);
		}
		const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
		const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
		const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
		const dataEnd = dataStart + compressedSize;
		if (dataEnd > zipBuf.length) {
			throw new ArchiveSecurityError(`Truncated ZIP entry data for "${fileName}"`, 400);
		}
		const rawData = zipBuf.subarray(dataStart, dataEnd);

		let content: Buffer;
		if (compressionMethod === 0) {
			content = Buffer.from(rawData);
		} else if (compressionMethod === 8) {
			content = zlib.inflateRawSync(rawData);
		} else {
			throw new ArchiveSecurityError(`Unsupported ZIP compression method (${compressionMethod}) for "${fileName}"`, 400);
		}

		entries.push({
			path: safePath,
			kind: 'file',
			content,
			mode: (externalAttr >>> 16) & 0o777 || 0o644,
		});
	}

	return entries;
}

export function extractArchiveEntries(filename: string, buffer: Buffer, blockedSegments: Set<string>): ArchiveEntry[] {
	const lower = filename.toLowerCase();
	// Check magic bytes as well as filename extension
	const isZip = lower.endsWith('.zip') || (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b);
	const isGzip = lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b);
	const isTar = lower.endsWith('.tar');

	if (isZip) {
		return parseZipArchive(buffer, blockedSegments);
	}
	if (isGzip) {
		let tarBuf: Buffer;
		try {
			tarBuf = zlib.gunzipSync(buffer);
		} catch {
			throw new ArchiveSecurityError('Invalid gzip archive', 400);
		}
		return parseTarArchive(tarBuf, blockedSegments);
	}
	if (isTar) {
		return parseTarArchive(buffer, blockedSegments);
	}
	throw new ArchiveSecurityError('Unsupported archive format. Supported: .zip, .tar.gz, .tgz, .tar', 400);
}

function buildTarHeader(name: string, size: number, typeFlag: string, mode: number, mtimeSec: number): Buffer {
	const header = Buffer.alloc(512, 0);
	const nameBuf = Buffer.from(name, 'utf8');
	nameBuf.subarray(0, 100).copy(header, 0);
	header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 'ascii');
	header.write('0000000\0', 108, 'ascii');
	header.write('0000000\0', 116, 'ascii');
	header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
	header.write(mtimeSec.toString(8).padStart(11, '0') + '\0', 136, 'ascii');
	header.fill(0x20, 148, 156);
	header.write(typeFlag, 156, 'ascii');
	header.write('ustar\0', 257, 'ascii');
	header.write('00', 263, 'ascii');

	let checksum = 0;
	for (let i = 0; i < 512; i += 1) checksum += header[i]!;
	header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
	return header;
}

function buildPaxPathRecord(fullPath: string): Buffer {
	const body = `path=${fullPath}\n`;
	let totalLen = Buffer.byteLength(body, 'utf8') + 2;
	let record = `${totalLen} ${body}`;
	while (Buffer.byteLength(record, 'utf8') !== totalLen) {
		totalLen = Buffer.byteLength(record, 'utf8');
		record = `${totalLen} ${body}`;
	}
	return Buffer.from(record, 'utf8');
}

export function createTarArchive(entries: ArchiveEntry[]): Buffer {
	const chunks: Buffer[] = [];
	const nowSec = Math.floor(Date.now() / 1000);

	for (const entry of entries) {
		const isDir = entry.kind === 'directory';
		const tarPath = isDir ? (entry.path.endsWith('/') ? entry.path : `${entry.path}/`) : entry.path;
		const content = isDir ? Buffer.alloc(0) : (entry.content ?? Buffer.alloc(0));
		const mode = entry.mode ?? (isDir ? 0o755 : 0o644);
		const mtimeSec = entry.mtimeMs ? Math.floor(entry.mtimeMs / 1000) : nowSec;

		if (Buffer.byteLength(tarPath, 'utf8') > 100) {
			const paxData = buildPaxPathRecord(tarPath);
			chunks.push(buildTarHeader(`PaxHeader/${tarPath.slice(-60)}`, paxData.length, 'x', 0o644, mtimeSec));
			chunks.push(paxData);
			const paxPad = (512 - (paxData.length % 512)) % 512;
			if (paxPad > 0) chunks.push(Buffer.alloc(paxPad, 0));
		}

		chunks.push(buildTarHeader(tarPath, content.length, isDir ? '5' : '0', mode, mtimeSec));
		if (!isDir && content.length > 0) {
			chunks.push(content);
			const pad = (512 - (content.length % 512)) % 512;
			if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
		}
	}

	chunks.push(Buffer.alloc(1024, 0));
	return Buffer.concat(chunks);
}

export function createTarGzArchive(entries: ArchiveEntry[]): Buffer {
	return zlib.gzipSync(createTarArchive(entries));
}
