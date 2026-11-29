import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const current = {N:65536,r:8,p:2,maxmem:96*1024*1024};
let active = 0;

async function compute(password,salt,upgraded) {
  if(active>=2) throw Object.assign(new Error('Sign-in is busy. Try again shortly.'),{code:429});
  active++;
  try {return await derive(password,salt,64,upgraded?current:{});}
  finally {active--;}
}

export async function hashPassword(password) {
  const salt='v2:'+randomBytes(16).toString('hex');
  const passwordHash=(await compute(password,salt.slice(3),true)).toString('hex');
  return {salt,passwordHash};
}

export async function verifyPassword(password,record) {
  const salt=record?.salt??'v2:853951031b6f453ef1cb00adf4340ca2';
  const upgraded=salt.startsWith('v2:');
  const calculated=await compute(password,upgraded?salt.slice(3):salt,upgraded);
  const expected=Buffer.from(record?.password??'0'.repeat(128),'hex');
  return Boolean(record&&expected.length===calculated.length&&timingSafeEqual(calculated,expected));
}
