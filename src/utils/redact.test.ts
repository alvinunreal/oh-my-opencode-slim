import { describe, expect, test } from 'bun:test';
import { redactSecretsForLog } from './redact';

// Partner-pattern fixtures are runtime-joined rather than written as
// contiguous string literals so secret scanning / GitHub push protection
// (repo blob scanning) does not flag this repository for carrying
// live-shaped credentials. AKIAIOSFODNN7EXAMPLE below stays verbatim:
// it is AWS's canonical documented example access key id.
const SK_TOKEN = ['sk-', 'proj-', 'abcdef1234567890', 'abcdef'].join('');
const GH_TOKEN = (kind: 'ghp' | 'gho' | 'ghu' | 'ghs' | 'ghr') =>
  [`${kind}`, '_', 'ABCDEFGHIJKLMNOP', 'QRSTUVWXYZ1234'].join('');
const XOX_TOKEN = (kind: 'b' | 'a' | 'p' | 'r' | 's') =>
  ['xox', kind, '-123456789012-', '1234567890123-', 'abcdefghijklmnop'].join(
    '',
  );
const BEARER_TOKEN = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  '.payload.sig',
].join('');

describe('redactSecretsForLog', () => {
  test('masks OpenAI-style sk- tokens (prefix/suffix kept, middle gone)', () => {
    const out = redactSecretsForLog(`call failed with ${SK_TOKEN} in env`);
    expect(out).toContain('sk-p');
    expect(out.endsWith('ef') || out.includes('…ef')).toBe(true);
    expect(out).not.toContain(SK_TOKEN);
    expect(out).toContain('…');
  });

  test('masks GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_)', () => {
    for (const kind of ['ghp', 'gho', 'ghu', 'ghs', 'ghr'] as const) {
      const token = GH_TOKEN(kind);
      const out = redactSecretsForLog(`auth: ${token}`);
      expect(out.startsWith('auth: gh')).toBe(true);
      expect(out).not.toContain(token);
      expect(out.slice('auth: '.length)).toContain('…');
    }
  });

  test('masks GitLab personal access tokens (glpat-…)', () => {
    const token = 'glpat-Abcdef1234567890123';
    const out = redactSecretsForLog(`gitlab ${token}`);
    expect(out).not.toContain(token);
    expect(out).toContain('glpa…23');
  });

  test('masks Slack tokens (xox[baprs]-…)', () => {
    for (const kind of ['b', 'a', 'p', 'r', 's'] as const) {
      const token = XOX_TOKEN(kind);
      const out = redactSecretsForLog(`slack ${token}`);
      expect(out).not.toContain(token);
      expect(out).toContain('xox');
    }
  });

  test('masks AWS access key ids and STS temporary keys (AKIA/ASIA…)', () => {
    // Canonical AWS-documented example key id — intentionally verbatim.
    const akia = 'AKIAIOSFODNN7EXAMPLE';
    const asia = 'ASIAIOSFODNN7EXAMPLE';
    for (const token of [akia, asia]) {
      const out = redactSecretsForLog(`key=${token}`);
      expect(out).toContain(token.slice(0, 4));
      expect(out).not.toContain(token);
    }
  });

  test('masks Bearer tokens (scheme kept, credential masked)', () => {
    const out = redactSecretsForLog(`Authorization: Bearer ${BEARER_TOKEN}`);
    expect(out).toContain('Bearer');
    expect(out).not.toContain(BEARER_TOKEN);
  });

  test('masks Basic and token-scheme credentials', () => {
    const basic = 'dXNlcjpwYXNzd29yZA==';
    const out = redactSecretsForLog(`Authorization: Basic ${basic}`);
    expect(out).toContain('Basic');
    expect(out).not.toContain(basic);
    const tokenScheme = 'sup3r-s3cret-session-token_value';
    const out2 = redactSecretsForLog(`token ${tokenScheme}`);
    expect(out2).toContain('token');
    expect(out2).not.toContain(tokenScheme);
  });

  test('masks authorization schemes regardless of case', () => {
    // Auth schemes are case-insensitive (RFC 9110 §11.1) and HTTP/2
    // stacks normalize header values' scheme casing in logs, so
    // lowercase/uppercase spellings must not leak the credential.
    const credential = 'abcdefghijklmnop';
    for (const scheme of ['bearer', 'BEARER', 'basic', 'BASIC', 'TOKEN']) {
      const out = redactSecretsForLog(`authorization: ${scheme} ${credential}`);
      expect(out).toContain(scheme);
      expect(out).not.toContain(credential);
    }
  });

  test('masks ONLY the password in URL credentials (user+host visible)', () => {
    const dsn = 'postgres://deploy:S3cr3tPass_w0rd@db.internal.io:5432/app';
    const out = redactSecretsForLog(`dsn: ${dsn}`);
    expect(out).toContain('postgres://deploy:');
    expect(out).toContain('@db.internal.io:5432/app');
    expect(out).not.toContain('S3cr3tPass_w0rd');
    expect(out).toContain('S3cr…rd');
    // scheme://user@ without a password is untouched.
    const plain = 'postgres://deploy@db.internal.io:5432/app';
    expect(redactSecretsForLog(`dsn: ${plain}`)).toBe(`dsn: ${plain}`);
  });

  test('host:port URLs with @ in path/query/fragment are not credentials', () => {
    // No userinfo here: the colon introduces a port, and the @ sits in
    // the path (Vite-style /@vite/client), query, or fragment. The URL
    // rule must not read "5173/" as a password and mask the port away.
    const cases = [
      'fetch failed http://localhost:5173/@vite/client (ECONNREFUSED)',
      'see https://example.com:8080/@user/profile',
      'redirect https://example.com:8080/login?next=@me',
      'anchor https://example.com:8080/docs#@section',
      'ipv6 http://[::1]:5173/@vite/client',
      'http://127.0.0.1:8080?user=@me',
      'https://example.com:8080#@section',
    ];
    for (const text of cases) {
      expect(redactSecretsForLog(text)).toBe(text);
    }
    // Percent-encoded delimiters inside a real password stay masked:
    // RFC 3986 userinfo carries / ? # only in encoded form.
    const encoded = 'https://user:p%40ss%2Fword@example.com/path';
    const out = redactSecretsForLog(`creds ${encoded}`);
    expect(out).not.toContain('p%40ss%2Fword');
    expect(out).toContain('@example.com/path');
  });

  test('masks through the last authority @ even with punctuation or encoded hosts', () => {
    for (const host of ['db.internal', '%65xample.com', '_service']) {
      const url = `https://user:p@word_hidden:secret@${host}/@profile`;
      const out = redactSecretsForLog(url);
      expect(out).not.toContain('word_hidden');
      expect(out).toEndWith(`@${host}/@profile`);
    }
  });

  test('still masks malformed credentials with raw delimiters', () => {
    for (const password of ['pa/ss', 'pa?ss', 'pa#ss', '1234/ss', '5173']) {
      const url = `https://user:${password}@example.com`;
      expect(redactSecretsForLog(url)).toBe('https://user:…@example.com');
    }
    const nested = 'http://localhost:5173/?to=https://user:pass@example.com';
    expect(redactSecretsForLog(nested)).toBe(nested.replace('pass', '…'));
    // Empty user name is valid userinfo (https://:password@host): the
    // password must still be masked.
    const emptyUser = 'https://:hunter2secret@example.com/path';
    const emptyOut = redactSecretsForLog(emptyUser);
    expect(emptyOut).not.toContain('hunter2secret');
    expect(emptyOut).toContain('@example.com/path');
    // A raw @ inside the password: URL parsing splits userinfo at the
    // LAST @, so masking must not stop at the first one and leave the
    // rest of the password in the log.
    const rawAt =
      'postgres://deploy:p@ssw0rd-verysecret@db.internal.io:5432/app';
    const rawAtOut = redactSecretsForLog(rawAt);
    expect(rawAtOut).not.toContain('ssw0rd-verysecret');
    expect(rawAtOut).toContain('postgres://deploy:');
    expect(rawAtOut).toContain('@db.internal.io:5432/app');
    // ...but a raw-delimiter password before a dotted host still ends
    // at the first @ when what follows is host + path (/@me is path).
    const pathAt = 'https://user:pa/ss@example.com/@me';
    expect(redactSecretsForLog(pathAt)).toBe('https://user:…@example.com/@me');
    // Unicode (IDN) hostnames: a host starting with a non-ASCII label
    // must not leave the whole password visible.
    for (const host of ['例子.com', 'münchen.de']) {
      const url = `https://user:hunter2secret@${host}/path`;
      const out = redactSecretsForLog(url);
      expect(out).not.toContain('hunter2secret');
      expect(out).toContain(`@${host}/path`);
    }
    // An embedded @ followed by dotted text is still password, not a
    // host: masking must not stop at the first label after that @.
    const dottedAt =
      'postgres://deploy:p@ss.word-secret@db.internal.io:5432/app';
    const dottedOut = redactSecretsForLog(dottedAt);
    expect(dottedOut).not.toContain('ss.word-secret');
    expect(dottedOut).toContain('postgres://deploy:');
    expect(dottedOut).toContain('@db.internal.io:5432/app');
    // A trailing-dot (FQDN) host still masks, and a Unicode host:port
    // URL with @ in the path is still not credentials.
    const fqdn = 'https://user:hunter2secret@example.com./path';
    expect(redactSecretsForLog(fqdn)).not.toContain('hunter2secret');
    const unicodePort = 'https://例子.com:8080/@user/profile';
    expect(redactSecretsForLog(unicodePort)).toBe(unicodePort);
  });

  test('masks Bearer credentials containing ~ (RFC 6750 b64token)', () => {
    const credential = 'abcd~efghijklmnop';
    const out = redactSecretsForLog(`Authorization: Bearer ${credential}`);
    expect(out).toContain('Bearer');
    expect(out).not.toContain(credential);
    expect(out).not.toContain('efghijklmnop');
  });

  test('masks generic long opaque runs (32+ chars)', () => {
    const token = 'Z9xQ1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7';
    const out = redactSecretsForLog(`api returned ${token} please check`);
    expect(out.startsWith('api returned Z9xQ')).toBe(true);
    expect(out).not.toContain(token);
  });

  test('masks credentials containing ~ (RFC 6750 b64token alphabet)', () => {
    // Tilde is a legal b64token character. Without it in the charset
    // the auth rule masked only the part before the first `~` and left
    // the rest of the credential in the log verbatim.
    const bearer = 'abcdefgh~ijklmnop1234567890';
    const out = redactSecretsForLog(`Authorization: Bearer ${bearer}`);
    expect(out).toBe('Authorization: Bearer abcd…90');
    expect(out).not.toContain('ijklmnop');
    // Same gap in the generic rule: a tilde split one 41-char opaque
    // token into two sub-32 runs that both passed through unmasked.
    const opaque = 'AbCdEfGhIjKlMnOp~QrStUvWxYz0123456789abcd';
    const out2 = redactSecretsForLog(`session ${opaque} end`);
    expect(out2).toBe('session AbCd…cd end');
    expect(out2).not.toContain(opaque);
  });

  test('masks every occurrence, not just the first', () => {
    const a = ['sk-', 'aaaaaaaaaaaaaaaa', 'aaaaaa'].join('');
    const b = GH_TOKEN('ghp');
    const out = redactSecretsForLog(`${a} and ${b}`);
    expect(out).not.toContain(a);
    expect(out).not.toContain(b);
  });

  test('benign task-output structure passes through unchanged', () => {
    const text = [
      'task_id: ses_8db21a44fe0a97cf',
      'state: running',
      '',
      '<task_result>',
      'Background task started.',
      '</task_result>',
    ].join('\n');
    expect(redactSecretsForLog(text)).toBe(text);
  });

  test('short session ids, short urls, and xml-ish content stay readable', () => {
    const text =
      '<task id="ses_abc123" state="completed">' +
      ' see https://api.example.com/v1 ' +
      'parent ses_deadbeef42';
    expect(redactSecretsForLog(text)).toBe(text);
  });

  test('long url paths are masked by the generic-run rule (accepted FP)', () => {
    // Honest assertion: a >32-char unbroken run inside a URL is masked.
    // Documented false-positive acceptance — the generic rule cannot
    // tell a long path from a secret.
    const long =
      'https://github.com/alvinunreal/oh-my-opencode-slim/pull/1174/files';
    const out = redactSecretsForLog(`see ${long} for review`);
    expect(out).not.toContain(long);
    expect(out).toContain('…');
  });

  test('empty and short strings pass through', () => {
    expect(redactSecretsForLog('')).toBe('');
    expect(redactSecretsForLog('plain text')).toBe('plain text');
  });

  test('straddle case: redact-then-slice shows the mask, not a raw prefix', () => {
    // Call-site ordering semantics: redact the FULL string, then slice
    // (here to 140, like the parse-miss preview). A 40-char opaque
    // secret starting at offset 100 must appear as its mask — slicing
    // first would leak the raw prefix of a boundary-straddling secret.
    const filler = 'a b '.repeat(25); // 100 chars, no long runs
    const secret = 'Q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0'; // 40 chars
    const tail = ' t u'.repeat(15); // 60 chars (leading space: exact run end)
    const input = `${filler}${secret}${tail}`;
    expect(input.length).toBe(200);

    const out = redactSecretsForLog(input).slice(0, 140);
    expect(out.length).toBe(140);
    expect(out).toContain('…');
    // The raw secret — and any 20-char raw prefix of it — is gone.
    expect(out).not.toContain(secret);
    expect(out).not.toContain(secret.slice(0, 20));
    // The mask marker sits right after the filler.
    expect(out.slice(100, 107)).toBe('Q1w2…z0');
  });

  test('accepted false positives: long paths, UUIDs, and hashes are masked', () => {
    // Documented as intended: the generic 32+ run rule masks long opaque
    // non-secrets too. Redaction errs toward masking.
    const filePath = '/mnt/d/GitRepos/oh-my-opencode-slim/dist/server/index.js';
    expect(redactSecretsForLog(filePath)).not.toContain(filePath);
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(redactSecretsForLog(`id ${uuid}`)).not.toContain(uuid);
    const sha256 =
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    expect(redactSecretsForLog(`sha ${sha256}`)).not.toContain(sha256);
  });
});

describe('redactSecretsForLog task output', () => {
  test('prose pass redacts the DSN password', () => {
    const input =
      'Subagent failed (sessionID: ses_5d4c3b): connection refused for postgres://deploy:hunter2@db';
    const out = redactSecretsForLog(input);
    expect(out).toContain('connection refused');
    expect(out).not.toContain('hunter2');
    expect(out).toContain('postgres://deploy:');
    expect(out).toContain('@db');
  });

  test('URL schemes are retained', () => {
    const input = 'see https://api.example.com/v1 and postgres://deploy@db';
    expect(redactSecretsForLog(input)).toBe(input);
  });
});
