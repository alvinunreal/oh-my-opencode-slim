import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FILE_LOGGING_DISABLE_ENV } from './env';
import {
  flushLoggerForTesting,
  initLogger,
  log,
  reportFailure,
  resetLogger,
} from './logger';

describe('logger', () => {
  let tmpDir: string;
  let origLogDir: string | undefined;
  let origFileLoggingDisabled: string | undefined;

  const logFiles = (dir: string): string[] =>
    fs
      .readdirSync(dir)
      .filter(
        (entry) =>
          entry.startsWith('oh-my-opencode-slim.') && entry.endsWith('.log'),
      );

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-test-'));
    origLogDir = process.env.OPENCODE_LOG_DIR;
    origFileLoggingDisabled = process.env[FILE_LOGGING_DISABLE_ENV];
    process.env.OPENCODE_LOG_DIR = tmpDir;
    delete process.env[FILE_LOGGING_DISABLE_ENV];
    resetLogger();
  });

  afterEach(async () => {
    await flushLoggerForTesting();
    if (origLogDir === undefined) {
      delete process.env.OPENCODE_LOG_DIR;
    } else {
      process.env.OPENCODE_LOG_DIR = origLogDir;
    }
    if (origFileLoggingDisabled === undefined) {
      delete process.env[FILE_LOGGING_DISABLE_ENV];
    } else {
      process.env[FILE_LOGGING_DISABLE_ENV] = origFileLoggingDisabled;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('log() silently no-ops before initLogger()', () => {
    log('should not crash');
    expect(fs.readdirSync(tmpDir).length).toBe(0);
  });

  test('disabled initLogger creates no directory, file, or retention cleanup', () => {
    const oldFileName = 'oh-my-opencode-slim.20260101T000000.log';
    const oldPath = path.join(tmpDir, oldFileName);
    fs.writeFileSync(oldPath, 'old log\n');
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldPath, new Date(eightDaysAgo), new Date(eightDaysAgo));

    const disabledDir = path.join(tmpDir, 'disabled', 'logs');
    process.env.OPENCODE_LOG_DIR = disabledDir;
    process.env[FILE_LOGGING_DISABLE_ENV] = '1';

    initLogger();

    expect(fs.existsSync(disabledDir)).toBe(false);

    // Point at the existing directory: retention must not run either.
    process.env.OPENCODE_LOG_DIR = tmpDir;
    initLogger();
    expect(fs.existsSync(oldPath)).toBe(true);
    expect(logFiles(tmpDir)).toEqual([oldFileName]);
  });

  test('disabled logging skips filesystem setup, retention, JSON, and stderr', async () => {
    const oldFileName = 'oh-my-opencode-slim.20260101T000000.log';
    const oldPath = path.join(tmpDir, oldFileName);
    fs.writeFileSync(oldPath, 'old log\n');
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldPath, new Date(eightDaysAgo), new Date(eightDaysAgo));

    process.env[FILE_LOGGING_DISABLE_ENV] = 'on';
    const mkdirSpy = spyOn(fs, 'mkdirSync');
    const openSpy = spyOn(fs, 'openSync');
    const stringifySpy = spyOn(JSON, 'stringify');
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(
      () => true,
    );
    let toJSONCalls = 0;
    const data = {
      toJSON() {
        toJSONCalls += 1;
        return { leaked: 'value' };
      },
    };

    try {
      initLogger();
      log('debug message', data);
      await flushLoggerForTesting();

      expect(mkdirSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
      expect(stringifySpy).not.toHaveBeenCalled();
      expect(toJSONCalls).toBe(0);
      // The aged file proves retention did not run.
      expect(logFiles(tmpDir)).toEqual([oldFileName]);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(stderrSpy).not.toHaveBeenCalled();
    } finally {
      mkdirSpy.mockRestore();
      openSpy.mockRestore();
      stringifySpy.mockRestore();
      errorSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  test('disabled existing file sink does not append queued or later entries', async () => {
    initLogger();
    log('written before disable');
    await flushLoggerForTesting();
    const [file] = logFiles(tmpDir);
    const filePath = path.join(tmpDir, file);

    log('queued before disable');
    process.env[FILE_LOGGING_DISABLE_ENV] = 'yes';
    log('after disable');
    delete process.env[FILE_LOGGING_DISABLE_ENV];
    log('after re-enable without init');
    await flushLoggerForTesting();

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('written before disable');
    expect(content).not.toContain('queued before disable');
    expect(content).not.toContain('after disable');
    expect(content).not.toContain('after re-enable without init');
  });

  test('disabled initLogger invalidates an existing file sink', async () => {
    initLogger();
    log('before disabled init');
    await flushLoggerForTesting();
    const [file] = logFiles(tmpDir);
    const filePath = path.join(tmpDir, file);

    process.env[FILE_LOGGING_DISABLE_ENV] = 'true';
    initLogger();
    delete process.env[FILE_LOGGING_DISABLE_ENV];
    log('after re-enable without init');
    await flushLoggerForTesting();

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('before disabled init');
    expect(content).not.toContain('after re-enable without init');
  });

  test('disabled init drops queued entries after an immediate enabled re-init', async () => {
    initLogger();
    log('queued before disabled init');
    process.env[FILE_LOGGING_DISABLE_ENV] = '1';
    initLogger();
    delete process.env[FILE_LOGGING_DISABLE_ENV];
    initLogger();
    log('new enabled entry');
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf8');
    expect(content).not.toContain('queued before disabled init');
    expect(content).toContain('new enabled entry');
  });

  test('resetLogger restores file logging after a disabled init', () => {
    process.env[FILE_LOGGING_DISABLE_ENV] = '1';
    initLogger();
    resetLogger();
    delete process.env[FILE_LOGGING_DISABLE_ENV];

    initLogger();
    log('after reset');
    expect(logFiles(tmpDir)).toHaveLength(1);
  });

  test('reportFailure writes redacted failures directly to stderr', () => {
    process.env[FILE_LOGGING_DISABLE_ENV] = '1';
    const stderrSpy = spyOn(fs, 'writeSync').mockImplementation(() => 0);
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    // Runtime-joined so secret scanning does not flag the fixture.
    const token = ['ghp_', 'ABCDEFGHIJKLMNOP', 'QRSTUVWXYZ1234'].join('');

    try {
      reportFailure(`init failed with ${token}`);

      expect(stderrSpy).toHaveBeenCalledTimes(1);
      expect(stderrSpy.mock.calls[0]?.[0]).toBe(2);
      const output = String(stderrSpy.mock.calls[0]?.[1]);
      expect(output).toContain('[oh-my-opencode-slim]');
      expect(output).toContain('init failed');
      expect(output).toContain('ghp_…34');
      expect(output).not.toContain(token);
      expect(output.endsWith('\n')).toBe(true);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(logFiles(tmpDir)).toHaveLength(0);
    } finally {
      stderrSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  test('reportFailure never replaces a synchronous stderr failure', () => {
    const stderrSpy = spyOn(fs, 'writeSync').mockImplementation(() => {
      throw new Error('stderr unavailable');
    });
    try {
      expect(() => reportFailure('original failure')).not.toThrow();
    } finally {
      stderrSpy.mockRestore();
    }
  });

  test('initLogger creates one process log file', () => {
    initLogger();
    log('test message');

    const files = logFiles(tmpDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^oh-my-opencode-slim\.\d{8}T\d{6}-\d+\.log$/);
  });

  test("initLogger('tui') tags the client log file", () => {
    initLogger('tui');
    log('client message');

    const files = logFiles(tmpDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^oh-my-opencode-slim\.tui-\d{8}T\d{6}-\d+\.log$/);
  });

  test('re-initializing in the same log directory reuses the file', async () => {
    initLogger();
    log('from first instance');
    initLogger();
    log('from second instance');
    await flushLoggerForTesting();

    const files = logFiles(tmpDir);
    expect(files).toHaveLength(1);
    const content = fs.readFileSync(path.join(tmpDir, files[0]), 'utf-8');
    expect(content).toContain('from first instance');
    expect(content).toContain('from second instance');
  });

  test('re-initializing in a changed log directory starts a new file', async () => {
    const firstDir = fs.mkdtempSync(path.join(tmpDir, 'first-log-'));
    const secondDir = fs.mkdtempSync(path.join(tmpDir, 'second-log-'));
    process.env.OPENCODE_LOG_DIR = firstDir;
    initLogger();
    log('first dir message');
    await flushLoggerForTesting();

    process.env.OPENCODE_LOG_DIR = secondDir;
    initLogger();
    log('second dir message');
    await flushLoggerForTesting();

    expect(logFiles(firstDir)).toHaveLength(1);
    const [secondFile] = logFiles(secondDir);
    expect(
      fs.readFileSync(path.join(secondDir, secondFile), 'utf-8'),
    ).toContain('second dir message');
  });

  test('falls back to stderr when logger initialization cannot create directory', async () => {
    const blockedLogDir = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(blockedLogDir, 'not a directory');
    process.env.OPENCODE_LOG_DIR = blockedLogDir;
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      initLogger();
      log('fallback message');
      await flushLoggerForTesting();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('falling back to stderr'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('fallback message'),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('falls back to stderr when the log file path is a directory', async () => {
    const probeDir = path.join(tmpDir, 'probe-log');
    process.env.OPENCODE_LOG_DIR = probeDir;
    initLogger();
    await flushLoggerForTesting();
    const [fileName] = logFiles(probeDir);

    const logDir = path.join(tmpDir, 'log-dir');
    fs.mkdirSync(path.join(logDir, fileName), { recursive: true });
    process.env.OPENCODE_LOG_DIR = logDir;
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      expect(() => initLogger()).not.toThrow();
      log('open failure fallback message');
      await flushLoggerForTesting();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('falling back to stderr'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('open failure fallback message'),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('falls back to stderr when appending a log entry fails', async () => {
    const logDir = path.join(tmpDir, 'log-dir');
    process.env.OPENCODE_LOG_DIR = logDir;
    initLogger();
    fs.rmSync(logDir, { recursive: true, force: true });
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      log('failed file write');
      await flushLoggerForTesting();
      log('subsequent fallback message');
      await flushLoggerForTesting();

      const fallbackWarnings = errorSpy.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.includes('falling back to stderr'),
      );

      expect(fallbackWarnings).toHaveLength(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed file write'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('subsequent fallback message'),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('warns once when multiple queued writes fail', async () => {
    const logDir = path.join(tmpDir, 'log-dir');
    process.env.OPENCODE_LOG_DIR = logDir;
    initLogger();
    fs.rmSync(logDir, { recursive: true, force: true });
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      log('first queued failure');
      log('second queued failure');
      log('third queued failure');
      await flushLoggerForTesting();

      const fallbackWarnings = errorSpy.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.includes('falling back to stderr'),
      );
      expect(fallbackWarnings).toHaveLength(1);

      for (const message of [
        'first queued failure',
        'second queued failure',
        'third queued failure',
      ]) {
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(message));
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('drops stale queued writes when a newer file sink is initialized', async () => {
    const oldLogDir = fs.mkdtempSync(path.join(tmpDir, 'old-log-'));
    const newLogDir = fs.mkdtempSync(path.join(tmpDir, 'new-log-'));
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      process.env.OPENCODE_LOG_DIR = oldLogDir;
      initLogger();
      log('stale message');
      fs.rmSync(oldLogDir, { recursive: true, force: true });

      process.env.OPENCODE_LOG_DIR = newLogDir;
      initLogger();
      log('new message');
      await flushLoggerForTesting();

      log('after stale failure');
      await flushLoggerForTesting();

      const [newFile] = logFiles(newLogDir);
      const content = fs.readFileSync(path.join(newLogDir, newFile), 'utf-8');
      expect(content).toContain('new message');
      expect(content).toContain('after stale failure');
      expect(errorSpy).not.toHaveBeenCalled();

      const fallbackWarnings = errorSpy.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.includes('falling back to stderr'),
      );
      expect(fallbackWarnings).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('keeps logging best-effort when stderr fallback throws', async () => {
    const logDir = path.join(tmpDir, 'log-dir');
    process.env.OPENCODE_LOG_DIR = logDir;
    initLogger();
    fs.rmSync(logDir, { recursive: true, force: true });
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {
      throw new Error('stderr unavailable');
    });

    try {
      expect(() => log('first failed write')).not.toThrow();
      await flushLoggerForTesting();

      expect(() => log('second failed write')).not.toThrow();
      await flushLoggerForTesting();

      errorSpy.mockImplementation(() => {});
      log('after stderr failure');
      await flushLoggerForTesting();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('after stderr failure'),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('writes log message with timestamp', async () => {
    initLogger();
    log('timestamped message');
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    expect(content).toMatch(/\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\]/);
    expect(content).toContain('timestamped message');
  });

  test('logs message with data object', async () => {
    initLogger();
    log('message with data', { key: 'value', number: 42 });
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    expect(content).toContain('"key":"value"');
    expect(content).toContain('"number":42');
  });

  test('logs message without extra JSON when no data', async () => {
    initLogger();
    log('message without data');
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    expect(content.trim()).toMatch(/message without data\s*$/);
  });

  test('appends multiple log entries', async () => {
    initLogger();
    log('first');
    log('second');
    log('third');
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const lines = fs
      .readFileSync(path.join(tmpDir, file), 'utf-8')
      .trim()
      .split('\n');
    expect(lines.length).toBe(3);
    expect(lines[0]).toContain('first');
    expect(lines[1]).toContain('second');
    expect(lines[2]).toContain('third');
  });

  test('cleanup deletes files older than 7 days', () => {
    const oldFileName = 'oh-my-opencode-slim.20260301T000000.log';
    const oldPath = path.join(tmpDir, oldFileName);
    fs.writeFileSync(oldPath, 'old log\n');

    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldPath, new Date(eightDaysAgo), new Date(eightDaysAgo));

    initLogger();
    log('init');

    const files = logFiles(tmpDir);
    expect(files).not.toContain(oldFileName);
    expect(files).toHaveLength(1);
  });

  test('cleanup preserves recent files', () => {
    const recentFileName = 'oh-my-opencode-slim.20260415T000000.log';
    const recentPath = path.join(tmpDir, recentFileName);
    fs.writeFileSync(recentPath, 'recent log\n');

    initLogger();

    const files = logFiles(tmpDir);
    expect(files).toContain(recentFileName);
  });

  test('cleanup with mixed-age files deletes only old ones', () => {
    const oldFileName = 'oh-my-opencode-slim.old.log';
    const oldPath = path.join(tmpDir, oldFileName);
    fs.writeFileSync(oldPath, 'old log\n');
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldPath, new Date(eightDaysAgo), new Date(eightDaysAgo));

    const recentFileName = 'oh-my-opencode-slim.recent.log';
    const recentPath = path.join(tmpDir, recentFileName);
    fs.writeFileSync(recentPath, 'recent log\n');

    initLogger();
    log('init');

    const files = logFiles(tmpDir);
    expect(files).not.toContain(oldFileName);
    expect(files).toContain(recentFileName);
    expect(files).toHaveLength(2);
  });

  test('cleanup with no existing files does not crash', () => {
    expect(() => initLogger()).not.toThrow();
    log('init');
    expect(logFiles(tmpDir)).toHaveLength(1);
  });

  test('cleanup deletes old bg-task files but preserves recent ones', () => {
    const bgDir = path.join(tmpDir, 'bg-tasks');
    fs.mkdirSync(bgDir, { recursive: true });
    const oldTask = path.join(bgDir, 'old-task.json');
    fs.writeFileSync(oldTask, '{}');
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldTask, new Date(eightDaysAgo), new Date(eightDaysAgo));
    const recentTask = path.join(bgDir, 'recent-task.json');
    fs.writeFileSync(recentTask, '{}');

    initLogger();

    expect(fs.existsSync(oldTask)).toBe(false);
    expect(fs.existsSync(recentTask)).toBe(true);
  });

  test('disabled initLogger leaves old bg-task files untouched', () => {
    const bgDir = path.join(tmpDir, 'bg-tasks');
    fs.mkdirSync(bgDir, { recursive: true });
    const oldTask = path.join(bgDir, 'old-task.json');
    fs.writeFileSync(oldTask, '{}');
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    fs.utimesSync(oldTask, new Date(eightDaysAgo), new Date(eightDaysAgo));

    process.env[FILE_LOGGING_DISABLE_ENV] = '1';
    initLogger();

    expect(fs.existsSync(oldTask)).toBe(true);
  });

  test('handles circular references in data', async () => {
    initLogger();
    const circular: any = { name: 'test' };
    circular.self = circular;

    expect(() => log('circular data', circular)).not.toThrow();
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    expect(content).toContain('circular data');
    expect(content).toContain('[unserializable]');
  });

  test('handles complex data structures', async () => {
    initLogger();
    log('complex data', {
      nested: { deep: { value: 'test' } },
      array: [1, 2, 3],
      boolean: true,
      null: null,
    });
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    expect(content).toContain('"nested":');
    expect(content).toContain('"array":[1,2,3]');
    expect(content).toContain('"boolean":true');
  });

  test('applies shape-based secret redaction at the compose point', async () => {
    initLogger();
    // Runtime-joined so secret scanning does not flag the fixture.
    const token = ['sk-', 'proj-', 'abcdef1234567890', 'abcdef'].join('');
    log('token leaked', { data: { token } });
    await flushLoggerForTesting();

    const [file] = logFiles(tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, file), 'utf-8');
    // Mask marker present, raw token gone …
    expect(content).toContain('sk-p…ef');
    expect(content).not.toContain(token);
    // … while the entry furniture (timestamp + message) stays intact.
    expect(content).toMatch(/\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\]/);
    expect(content).toContain('token leaked');
  });

  test('stderr fallback entries are redacted too', async () => {
    const blockedLogDir = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(blockedLogDir, 'not a directory');
    process.env.OPENCODE_LOG_DIR = blockedLogDir;
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      initLogger();
      // Runtime-joined so secret scanning does not flag the fixture.
      const token = ['ghp_', 'ABCDEFGHIJKLMNOP', 'QRSTUVWXYZ1234'].join('');
      log('stderr leak', { token });
      await flushLoggerForTesting();

      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ghp_…34'));
      const entry = errorSpy.mock.calls.find(
        (call) =>
          typeof call[0] === 'string' && call[0].includes('stderr leak'),
      );
      expect(entry?.[0]).not.toContain(token);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
