import { XMLParser } from 'fast-xml-parser';

export class XmlFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlFormatError';
  }
}

const parser = new XMLParser({
  ignoreAttributes: true,
  processEntities: false,
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function parseXmlRoot(xml: string): Record<string, unknown> {
  if (xml.trim().length === 0) {
    throw new XmlFormatError('XML body is empty');
  }

  let parsed: unknown;
  try {
    parsed = parser.parse(xml);
  } catch {
    throw new XmlFormatError('XML parsing failed');
  }

  const rootContainer = asRecord(parsed);
  const root = rootContainer ? asRecord(rootContainer['xml']) : null;
  if (!root) {
    throw new XmlFormatError('XML root must be <xml>');
  }
  return root;
}

export function readXmlString(node: Record<string, unknown>, field: string): string | undefined {
  const value = node[field];
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value) && value.length > 0) {
    const first: unknown = value[0];
    if (typeof first === 'string') {
      return first;
    }
    if (typeof first === 'number' || typeof first === 'boolean') {
      return String(first);
    }
  }
  return undefined;
}
