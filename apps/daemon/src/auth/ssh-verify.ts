import { execFile } from 'node:child_process';
import fs from 'node:fs';

const SAFE_UNIX_USER = /^[a-zA-Z0-9._-]{1,64}$/;

/**
 * Checks whether this host supports Linux `/etc/shadow` SSH password verification.
 */
export function canVerifySystemSshPassword(): boolean {
	if (process.platform !== 'linux') return false;
	try {
		fs.accessSync('/etc/shadow', fs.constants.R_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Verifies a Linux system user's password (e.g. `root` SSH password) against `/etc/shadow`
 * using the OS `libcrypt.so.1` (`yescrypt`, `sha512crypt`, `bcrypt`, etc.).
 * Password is sent over stdin (never on command-line arguments) and compared in constant time.
 */
export async function verifySystemSshPassword(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
	const user = username.trim() || 'root';
	if (!SAFE_UNIX_USER.test(user)) {
		return { ok: false, error: 'Invalid system username' };
	}
	if (!password) {
		return { ok: false, error: 'Password is required' };
	}
	if (!canVerifySystemSshPassword()) {
		return { ok: false, error: 'System /etc/shadow verification is not available on this host' };
	}

	let storedHash: string | null = null;
	try {
		const shadow = fs.readFileSync('/etc/shadow', 'utf8');
		for (const line of shadow.split('\n')) {
			if (!line || line.startsWith('#')) continue;
			const parts = line.split(':');
			if (parts[0] === user) {
				storedHash = parts[1] ?? '';
				break;
			}
		}
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : 'Unable to read /etc/shadow' };
	}

	if (!storedHash || storedHash === '!' || storedHash === '*' || storedHash === '!!' || storedHash.startsWith('!')) {
		return { ok: false, error: `User "${user}" does not have a password login configured` };
	}

	const pyScript = [
		'import ctypes, hmac, json, sys',
		'payload = json.loads(sys.stdin.read())',
		'pw = payload["password"].encode("utf-8")',
		'stored = payload["stored"].encode("utf-8")',
		'lib = None',
		'for name in ("libcrypt.so.1", "libcrypt.so", "libc.so.6"):',
		'    try:',
		'        lib = ctypes.CDLL(name)',
		'        break',
		'    except OSError:',
		'        pass',
		'if lib is None:',
		'    sys.exit(2)',
		'lib.crypt.argtypes = [ctypes.c_char_p, ctypes.c_char_p]',
		'lib.crypt.restype = ctypes.c_char_p',
		'res = lib.crypt(pw, stored)',
		'if not res:',
		'    sys.exit(1)',
		'ok = hmac.compare_digest(res, stored)',
		'sys.exit(0 if ok else 1)',
	].join('\n');

	return new Promise((resolve) => {
		const child = execFile('python3', ['-c', pyScript], { timeout: 5000 }, (err) => {
			if (!err) {
				resolve({ ok: true });
			} else {
				const code = (err as { code?: number | string }).code;
				if (code === 1 || code === '1') {
					resolve({ ok: false, error: 'Incorrect SSH password' });
				} else {
					resolve({ ok: false, error: 'SSH password verification failed on host' });
				}
			}
		});
		child.stdin?.end(JSON.stringify({ password, stored: storedHash }));
	});
}
