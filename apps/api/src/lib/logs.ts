/**
 * Workflow-log normalization for the Actions BFF read slice.
 *
 * Forgejo serves runner output as plain text: UTF-8 with CRLF line endings and
 * embedded ANSI SGR escape sequences. The ForgeLite contract transports that
 * output inside JSON (`WorkflowLogResponse.text`), so this module applies the
 * only transformations the BFF is allowed to make:
 *
 *  - CRLF is normalized to LF before storage/transport (a stray CRLF would
 *    otherwise surface as an extra blank line or a stray carriage return in
 *    the terminal component);
 *  - ANSI escape sequences are preserved verbatim so the SPA can render
 *    colours and progress output — they are never stripped server-side;
 *  - the stored text is capped to {@link MAX_LOG_BYTES} of UTF-8 so a single
 *    huge job log cannot balloon the JSON response. Truncation happens on a
 *    decoded UTF-8 boundary (never splitting a multi-byte character) and drops
 *    an incomplete trailing ANSI sequence, so the delivered text is always a
 *    well-formed prefix. `truncated` tells the UI to show a notice.
 *
 * Logs are untrusted content: the route returns them only as escaped JSON
 * strings, never as HTML. Nothing here interprets or renders escape sequences.
 */

/** Hard ceiling for the `text` field of one log response (2 MiB, UTF-8). */
export const MAX_LOG_BYTES = 2 * 1024 * 1024

export interface PreparedLogText {
  text: string
  truncated: boolean
}

const UTF8_BOM = 0xfeff

/** Matches an incomplete CSI escape sequence at the end of a string. */
const INCOMPLETE_CSI_SUFFIX = /\u001b(?:\[[0-9;?]*[ -/]*)?$/

/**
 * Normalize line endings without touching terminal control sequences. A lone
 * CR is left in place: it is meaningful progress-bar redraw content, not a
 * line ending. Only CRLF pairs are rewritten.
 */
export function normalizeLogText(raw: string): string {
  const text = raw.charCodeAt(0) === UTF8_BOM ? raw.slice(1) : raw
  return text.replace(/\r\n/g, '\n')
}

/**
 * Cap `text` to `maxBytes` UTF-8 bytes. Returns the decoded prefix, backing up
 * over UTF-8 continuation bytes so a multi-byte character is never split, and
 * removing a trailing partial CSI sequence.
 */
export function truncateLogText(text: string, maxBytes: number = MAX_LOG_BYTES): PreparedLogText {
  if (maxBytes <= 0) {
    return { text: '', truncated: text.length > 0 }
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false }
  }

  const buffer = Buffer.from(text, 'utf8')
  let end = Math.min(maxBytes, buffer.length)
  // `buffer[end]` is the first excluded byte. If it sits inside a UTF-8
  // sequence it is a 10xxxxxx continuation byte; step back to the sequence
  // start so the decoded prefix contains only complete characters.
  while (end > 0 && ((buffer[end] ?? 0) & 0b1100_0000) === 0b1000_0000) {
    end -= 1
  }
  const prefix = dropIncompleteAnsiSuffix(buffer.subarray(0, end).toString('utf8'))
  return { text: prefix, truncated: true }
}

/** Normalize then byte-cap; the helper the route actually calls. */
export function prepareLogText(raw: string, maxBytes: number = MAX_LOG_BYTES): PreparedLogText {
  return truncateLogText(normalizeLogText(raw), maxBytes)
}

function dropIncompleteAnsiSuffix(text: string): string {
  return text.replace(INCOMPLETE_CSI_SUFFIX, '')
}
