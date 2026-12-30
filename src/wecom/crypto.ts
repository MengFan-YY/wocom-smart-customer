import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const AES_BLOCK_BYTES = 32;
const ENCODING_AES_KEY_PATTERN = /^[A-Za-z0-9]{43}$/;

export class WeComCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeComCryptoError';
  }
}

export interface DecryptMessageInput {
  token: string;
  encodingAesKey: string;
  receiveId: string;
  timestamp: string;
  nonce: string;
  msgSignature: string;
  encrypted: string;
}

export interface EncryptMessageInput {
  encodingAesKey: string;
  receiveId: string;
  plaintext: string;
}

export function computeSignature(token: string, timestamp: string, nonce: string, encrypted: string): string {
  return createHash('sha1')
    .update([token, timestamp, nonce, encrypted].sort().join(''), 'utf8')
    .digest('hex');
}

export function verifySignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypted: string,
  signature: string,
): boolean {
  const expected = Buffer.from(computeSignature(token, timestamp, nonce, encrypted), 'utf8');
  const received = Buffer.from(signature.toLowerCase(), 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function decodeAesKey(encodingAesKey: string): Buffer {
  if (!ENCODING_AES_KEY_PATTERN.test(encodingAesKey)) {
    throw new WeComCryptoError('Invalid EncodingAESKey');
  }
  const key = Buffer.from(`${encodingAesKey}=`, 'base64');
  if (key.length !== 32) {
    throw new WeComCryptoError('Invalid EncodingAESKey');
  }
  return key;
}

function decryptPayload(encrypted: string, key: Buffer, receiveId: string): string {
  const encryptedBuffer = Buffer.from(encrypted, 'base64');
  if (encryptedBuffer.length === 0 || encryptedBuffer.length % 16 !== 0) {
    throw new WeComCryptoError('Invalid encrypted payload');
  }

  let decrypted: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    decipher.setAutoPadding(false);
    decrypted = Buffer.concat([decipher.update(encryptedBuffer), decipher.final()]);
  } catch {
    throw new WeComCryptoError('Unable to decrypt payload');
  }

  const padLength = decrypted[decrypted.length - 1];
  if (padLength === undefined || padLength < 1 || padLength > AES_BLOCK_BYTES || padLength > decrypted.length) {
    throw new WeComCryptoError('Invalid padding');
  }
  for (let index = decrypted.length - padLength; index < decrypted.length; index += 1) {
    if (decrypted[index] !== padLength) {
      throw new WeComCryptoError('Invalid padding');
    }
  }

  const unpadded = decrypted.subarray(0, decrypted.length - padLength);
  if (unpadded.length < 20) {
    throw new WeComCryptoError('Decrypted payload is too short');
  }

  const messageLength = unpadded.readUInt32BE(16);
  if (messageLength > unpadded.length - 20) {
    throw new WeComCryptoError('Invalid message length');
  }

  const messageEnd = 20 + messageLength;
  const actualReceiveId = unpadded.subarray(messageEnd).toString('utf8');
  if (actualReceiveId !== receiveId) {
    throw new WeComCryptoError('ReceiveId mismatch');
  }

  return unpadded.subarray(20, messageEnd).toString('utf8');
}

export function decryptMessage(input: DecryptMessageInput): string {
  if (!verifySignature(input.token, input.timestamp, input.nonce, input.encrypted, input.msgSignature)) {
    throw new WeComCryptoError('Signature verification failed');
  }
  return decryptPayload(input.encrypted, decodeAesKey(input.encodingAesKey), input.receiveId);
}

export function encryptMessage(input: EncryptMessageInput): string {
  const key = decodeAesKey(input.encodingAesKey);
  const message = Buffer.from(input.plaintext, 'utf8');
  const messageLength = Buffer.alloc(4);
  messageLength.writeUInt32BE(message.length, 0);

  const raw = Buffer.concat([
    randomBytes(16),
    messageLength,
    message,
    Buffer.from(input.receiveId, 'utf8'),
  ]);
  const padLength = AES_BLOCK_BYTES - (raw.length % AES_BLOCK_BYTES);
  const padded = Buffer.concat([raw, Buffer.alloc(padLength, padLength)]);

  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  return encrypted.toString('base64');
}
