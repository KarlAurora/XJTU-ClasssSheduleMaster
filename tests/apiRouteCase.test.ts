import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { it, expect } from 'vitest';
import { createApp } from '../server/index';
it('API path case handling must enforce identical security policy',async()=>{
  const server=http.createServer(createApp());
  await new Promise<void>((resolve,reject)=>{server.on('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const port=(server.address() as AddressInfo).port;
  const req=(path:string)=>new Promise<number>((resolve,reject)=>{http.get({hostname:'127.0.0.1',port,path},r=>{r.resume();resolve(r.statusCode!)}).on('error',reject)});
  try{expect(await req('/api/xkfw/campuses')).toBe(403);expect(await req('/API/xkfw/campuses')).toBe(403)}
  finally{await new Promise<void>(r=>server.close(()=>r()))}
});
