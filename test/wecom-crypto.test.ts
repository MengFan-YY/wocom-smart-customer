import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  computeSignature,
  decryptMessage,
  encryptMessage,
  verifySignature,
  WeComCryptoError,
} from '../src/wecom/crypto.js';

const OFFICIAL_TOKEN = 'QDG6eK';
const OFFICIAL_AES_KEY = 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C';
const OFFICIAL_CORP_ID = 'wx5823bf96d3bd56c7';
const OFFICIAL_TIMESTAMP = '1409659813';
const OFFICIAL_NONCE = '1372623149';
const OFFICIAL_SIGNATURE = '477715d11cdb4164915debcba66cb864d751f3e6';
const OFFICIAL_CIPHERTEXT =
  'RypEvHKD8QQKFhvQ6QleEB4J58tiPdvo+rtK1I9qca6aM/wvqnLSV5zEPeusUiX5L5X/0lWfrf0QADHHhGd3QczcdCUpj911L3vg3W/sYYvuJTs3TUUkSUXxaccAS0qhxchrRYt66wiSpGLYL42aM6A8dTT+6k4aSknmPj48kzJs8qLjvd4Xgpue06DOdnLxAUHzM6+kDZ+HMZfJYuR+LtwGc2hgf5gsijff0ekUNXZiqATP7PF5mZxZ3Izoun1s4zG4LUMnvw2r+KqCKIw+3IQH03v+BCA9nMELNqbSf6tiWSrXJB3LAVGUcallcrw8V2t9EL4EhzJWrQUax5wLVMNS0+rUPA3k22Ncx4XXZS9o0MBH27Bo6BpNelZpS+/uh9KsNlY6bHCmJU9p8g7m3fVKn28H3KDYA5Pl/T8Z1ptDAVe0lXdQ2YoyyH2uyPIGHBZZIs2pDBS8R07+qN+E7Q==';

describe('WeCom callback crypto', () => {
  test('matches the signature and decrypts the official documentation sample', () => {
    assert.equal(
      computeSignature(OFFICIAL_TOKEN, OFFICIAL_TIMESTAMP, OFFICIAL_NONCE, OFFICIAL_CIPHERTEXT),
      OFFICIAL_SIGNATURE,
    );
    assert.equal(
      verifySignature(
        OFFICIAL_TOKEN,
        OFFICIAL_TIMESTAMP,
        OFFICIAL_NONCE,
        OFFICIAL_CIPHERTEXT,
        OFFICIAL_SIGNATURE,
      ),
      true,
    );

    const plaintext = decryptMessage({
      token: OFFICIAL_TOKEN,
      encodingAesKey: OFFICIAL_AES_KEY,
      receiveId: OFFICIAL_CORP_ID,
      timestamp: OFFICIAL_TIMESTAMP,
      nonce: OFFICIAL_NONCE,
      msgSignature: OFFICIAL_SIGNATURE,
      encrypted: OFFICIAL_CIPHERTEXT,
    });

    assert.match(plaintext, /<Content><!\[CDATA\[hello\]\]><\/Content>/);
    assert.match(plaintext, /<ToUserName><!\[CDATA\[wx5823bf96d3bd56c7\]\]><\/ToUserName>/);
  });

  test('round-trips a message and rejects a tampered signature', () => {
    const plaintext = '<xml><Content><![CDATA[你好，微信客服]]></Content></xml>';
    const encrypted = encryptMessage({
      encodingAesKey: OFFICIAL_AES_KEY,
      receiveId: OFFICIAL_CORP_ID,
      plaintext,
    });
    const signature = computeSignature(
      OFFICIAL_TOKEN,
      OFFICIAL_TIMESTAMP,
      OFFICIAL_NONCE,
      encrypted,
    );

    assert.equal(
      decryptMessage({
        token: OFFICIAL_TOKEN,
        encodingAesKey: OFFICIAL_AES_KEY,
        receiveId: OFFICIAL_CORP_ID,
        timestamp: OFFICIAL_TIMESTAMP,
        nonce: OFFICIAL_NONCE,
        msgSignature: signature,
        encrypted,
      }),
      plaintext,
    );

    assert.throws(
      () =>
        decryptMessage({
          token: OFFICIAL_TOKEN,
          encodingAesKey: OFFICIAL_AES_KEY,
          receiveId: OFFICIAL_CORP_ID,
          timestamp: OFFICIAL_TIMESTAMP,
          nonce: OFFICIAL_NONCE,
          msgSignature: '0'.repeat(40),
          encrypted,
        }),
      WeComCryptoError,
    );
  });

  test('rejects a mismatched CorpID and invalid EncodingAESKey', () => {
    const plaintext = '<xml><Content><![CDATA[test]]></Content></xml>';
    const encrypted = encryptMessage({
      encodingAesKey: OFFICIAL_AES_KEY,
      receiveId: OFFICIAL_CORP_ID,
      plaintext,
    });
    const signature = computeSignature(
      OFFICIAL_TOKEN,
      OFFICIAL_TIMESTAMP,
      OFFICIAL_NONCE,
      encrypted,
    );

    assert.throws(
      () =>
        decryptMessage({
          token: OFFICIAL_TOKEN,
          encodingAesKey: OFFICIAL_AES_KEY,
          receiveId: 'wx_other_corp',
          timestamp: OFFICIAL_TIMESTAMP,
          nonce: OFFICIAL_NONCE,
          msgSignature: signature,
          encrypted,
        }),
      /ReceiveId mismatch/,
    );

    assert.throws(
      () =>
        decryptMessage({
          token: OFFICIAL_TOKEN,
          encodingAesKey: 'too-short',
          receiveId: OFFICIAL_CORP_ID,
          timestamp: OFFICIAL_TIMESTAMP,
          nonce: OFFICIAL_NONCE,
          msgSignature: signature,
          encrypted,
        }),
      /Invalid EncodingAESKey/,
    );
  });
});
