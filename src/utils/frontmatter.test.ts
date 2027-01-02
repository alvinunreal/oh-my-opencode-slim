import { describe, expect, it } from 'bun:test';
import { parseFrontmatter } from './frontmatter';

describe('parseFrontmatter', () => {
  it('parses basic frontmatter block', () => {
    const input = '---\nkey: value\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value' });
  });

  it('returns null for content without frontmatter', () => {
    expect(parseFrontmatter('just some text')).toBeNull();
  });

  it('strips surrounding quotes from values', () => {
    const input = '---\ntitle: "Hello World"\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({ title: 'Hello World' });
  });

  it('handles single-quoted values', () => {
    const input = "---\nname: 'test'\n---\nbody";
    expect(parseFrontmatter(input)).toEqual({ name: 'test' });
  });

  it('handles multiple key-value pairs', () => {
    const input = '---\nurl: https://example.com\ntitle: Example\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({
      url: 'https://example.com',
      title: 'Example',
    });
  });

  it('handles CRLF line endings', () => {
    const input = '---\r\nkey: value\r\n---\r\nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value' });
  });

  it('skips lines without key-value pattern', () => {
    const input = '---\nkey: value\n# comment\nother: thing\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value', other: 'thing' });
  });

  it('returns null for missing closing delimiter', () => {
    expect(parseFrontmatter('---\nkey: value')).toBeNull();
  });

  it('parses frontmatter after a UTF-8 BOM', () => {
    const input = '\uFEFF---\nkey: value\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value' });
  });

  it('parses BOM frontmatter with CRLF line endings', () => {
    const input = '\uFEFF---\r\nkey: value\r\n---\r\nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value' });
  });

  it('does not treat a line starting with --- as the closing delimiter', () => {
    const input =
      '---\nkey: value\n---not-a-delimiter\nother: thing\n---\nbody';
    expect(parseFrontmatter(input)).toEqual({
      key: 'value',
      other: 'thing',
    });
  });

  it('returns null when the only candidate closing line is ----', () => {
    expect(parseFrontmatter('---\nkey: value\n----\nbody')).toBeNull();
  });

  it('accepts trailing spaces on the closing delimiter line', () => {
    const input = '---\nkey: value\n---  \nbody';
    expect(parseFrontmatter(input)).toEqual({ key: 'value' });
  });

  it('accepts a closing delimiter at end of input', () => {
    expect(parseFrontmatter('---\nkey: value\n---')).toEqual({
      key: 'value',
    });
  });
  it('parses an empty frontmatter block as an empty record', () => {
    expect(parseFrontmatter('---\n---\nbody')).toEqual({});
    expect(parseFrontmatter('---\r\n---\r\nbody')).toEqual({});
    expect(parseFrontmatter('---\n---')).toEqual({});
  });

  it('records a __proto__ key as an own property', () => {
    const result = parseFrontmatter(
      '---\n__proto__: kept\nname: test\n---\nbody',
    );
    expect(result).not.toBeNull();
    expect(Object.hasOwn(result as object, '__proto__')).toBe(true);
    expect(
      Object.getOwnPropertyDescriptor(result as object, '__proto__')?.value,
    ).toBe('kept');
    expect(result?.name).toBe('test');
  });
});
