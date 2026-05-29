import { readFileSync } from 'fs';
import { sha256 } from '@noble/hashes/sha256';
import * as bitcoin from 'bitcoinjs-lib';
import * as wif from 'wif';
import * as ecc from '@bitcoinerlab/secp256k1';
bitcoin.initEccLib(ecc);
const ECPair = (await import('ecpair')).ECPairFactory(ecc);

const NETWORK = { messagePrefix:'Texitcoin Signed Message:\n', bech32:'txc', bip32:{public:0x0488b21e,private:0x0488ade4}, pubKeyHash:0x42, scriptHash:0x32, wif:0xc2 };

const enc=new TextEncoder(), dec=new TextDecoder();
const toHex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
const hexToBytes=h=>{const o=new Uint8Array(h.length/2);for(let i=0;i<o.length;i++)o[i]=parseInt(h.slice(i*2,i*2+2),16);return o;};
function decodeCipher(s){s=s.trim();if(/^[0-9a-fA-F]+$/.test(s)&&s.length%2===0)return hexToBytes(s);const bin=Buffer.from(s.replace(/\s+/g,''),'base64');const t=bin.toString('utf8');if(/^[0-9a-fA-F]+$/.test(t)&&t.length%2===0)return hexToBytes(t);return new Uint8Array(bin);}
const key=sha256(enc.encode(toHex(sha256(enc.encode(process.env.backup_secret)))));
const ivO=enc.encode(toHex(sha256(enc.encode('private-key-store'))).slice(0,16));
const ivI=enc.encode(toHex(sha256(enc.encode('private-key'))).slice(0,16));
async function dec1(ct,iv){const k=await crypto.subtle.importKey('raw',key,{name:'AES-CBC'},false,['decrypt']);return new Uint8Array(await crypto.subtle.decrypt({name:'AES-CBC',iv},k,ct));}
const text=readFileSync('/tmp/backup22.txt','utf8');
const outer=dec.decode(await dec1(decodeCipher(text),ivO));
const parts=outer.split(',').map(s=>s.trim()).filter(Boolean);
for(const p of parts){const [ew,type='0']=p.split('|');const w=dec.decode(await dec1(decodeCipher(ew),ivI)).trim();
  const dec2=wif.decode(w);
  const kp=ECPair.fromPrivateKey(Buffer.from(dec2.privateKey),{network:NETWORK,compressed:dec2.compressed});
  const pub=Buffer.from(kp.publicKey);
  let addr;
  if(type==='1'){const p2wpkh=bitcoin.payments.p2wpkh({pubkey:pub,network:NETWORK});addr=bitcoin.payments.p2sh({redeem:p2wpkh,network:NETWORK}).address;}
  else addr=bitcoin.payments.p2pkh({pubkey:pub,network:NETWORK}).address;
  console.log(type,addr,w);
}
