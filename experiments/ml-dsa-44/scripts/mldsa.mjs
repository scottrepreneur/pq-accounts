import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));

const [cmd, seedHex, msgHex] = process.argv.slice(2);
const keys = ml_dsa44.keygen(bytes(seedHex));

if (cmd === 'pk') {
  process.stdout.write(hex(keys.publicKey));
} else if (cmd === 'sign') {
  const msg = bytes(msgHex);
  const sig = ml_dsa44.sign(msg, keys.secretKey, { extraEntropy: false });
  if (!ml_dsa44.verify(sig, msg, keys.publicKey)) throw new Error('noble self-verify failed');
  process.stdout.write(hex(sig));
} else {
  throw new Error('usage: mldsa.mjs pk|sign <seed> [msg]');
}
