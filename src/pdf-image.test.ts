// @vitest-environment node
import {expect,it} from 'vitest';
import {imageBytes,removeStampBackground} from './pdf-image';
it('removes white paper while retaining red and black ink and existing alpha',()=>{
 const pixels=new Uint8ClampedArray([255,255,255,255,190,15,25,255,10,10,10,128,245,240,235,255]);
 const red=removeStampBackground(pixels,'red',220),white=removeStampBackground(pixels,'white',220);
 expect([red[3],red[7],red[11],red[15]]).toEqual([0,255,0,0]);expect([white[3],white[7],white[11],white[15]]).toEqual([0,255,128,0]);
 expect(pixels[3]).toBe(255);
});
it('adjusts removal strength and keeps partially transparent antialiased ink',()=>{
 const pixels=new Uint8ClampedArray([180,150,150,255,205,205,205,255]);
 expect(removeStampBackground(pixels,'red',250)[3]).toBeGreaterThan(removeStampBackground(pixels,'red',100)[3]);
 expect(removeStampBackground(pixels,'white',220)[7]).toBeGreaterThan(0);expect(removeStampBackground(pixels,'white',220)[7]).toBeLessThan(255);
});
it('rejects external resources, SVG and data with the wrong raster signature',()=>{
 for(const data of ['https://example.com/seal.png','data:image/svg+xml;base64,AAAA','data:image/png;base64,/9g=','data:image/jpeg;base64,AAAA'])expect(()=>imageBytes(data)).toThrow();
});
