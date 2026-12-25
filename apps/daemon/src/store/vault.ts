import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface EncryptedBlob {
	v: 1;
	iv: string;
	tag: string;
	data: string;
}

/**
 * Atomic JSON file store + AES-256-GCM encryption vault with zero native dependencies.
 */
export class PanelVault {
	public readonly dataDir: string;
	private readonly masterKey: Buffer;
	private readonly jwtSecret: Buffer;

	constructor(dataDir: string, encryptionKeyHex?: string) {
		this.dataDir = path.resolve(dataDir);
		fs.mkdirSync(this.dataDir, { recursive: true });
		this.masterKey = this.loadOrCreateKey('master.key', encryptionKeyHex);
		this.jwtSecret = this.loadOrCreateKey('jwt.key');
	}

	private loadOrCreateKey(filename: string, providedHex?: string): Buffer {
		if (providedHex && /^[0-9a-fA-F]{64}$/.test(providedHex.trim())) {
			return Buffer.from(providedHex.trim(), 'hex');
		}
		const keyPath = path.join(this.dataDir, filename);
		if (fs.existsSync(keyPath)) {
			const raw = fs.readFileSync(keyPath, 'utf8').trim();
			if (/^[0-9a-fA-F]{64}$/.test(raw)) {
				return Buffer.from(raw, 'hex');
			}
		}
		const key = crypto.randomBytes(32);
		fs.writeFileSync(keyPath, key.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
		try {
			if (process.platform !== 'win32') fs.chmodSync(keyPath, 0o600);
		} catch {
			// ignore
		}
		return key;
	}

	public getJwtSecret(): Uint8Array {
		return new Uint8Array(this.jwtSecret);
	}

	public encrypt(plaintext: string): EncryptedBlob {
		const iv = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
		const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
		const tag = cipher.getAuthTag();
		return {
			v: 1,
			iv: iv.toString('base64'),
			tag: tag.toString('base64'),
			data: encrypted.toString('base64'),
		};
	}

	public decrypt(blob: EncryptedBlob): string {
		const iv = Buffer.from(blob.iv, 'base64');
		const tag = Buffer.from(blob.tag, 'base64');
		const ciphertext = Buffer.from(blob.data, 'base64');
		const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
		decipher.setAuthTag(tag);
		const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
		return plain.toString('utf8');
	}

	public readJson<T>(relativeFile: string, fallback: T): T {
		const fullPath = path.join(this.dataDir, relativeFile);
		if (!fs.existsSync(fullPath)) return fallback;
		try {
			return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T;
		} catch {
			return fallback;
		}
	}

	public writeJson(relativeFile: string, value: unknown): void {
		const fullPath = path.join(this.dataDir, relativeFile);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		const tmpPath = `${fullPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
		fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
		fs.renameSync(tmpPath, fullPath);
		try {
			if (process.platform !== 'win32') fs.chmodSync(fullPath, 0o600);
		} catch {
			// ignore
		}
	}
}
