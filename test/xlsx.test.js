'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const { buildXlsx, crc32, zipStore } = require('../src/xlsx');

test('crc32 matches zlib reference', () => {
  const data = Buffer.from('SpendWise test payload 123');
  assert.strictEqual(crc32(data), zlib.crc32(data));
});

test('zip has correct local and central signatures', () => {
  const zip = zipStore([{ name: 'a.txt', data: Buffer.from('hello') }]);
  assert.strictEqual(zip.readUInt32LE(0), 0x04034b50);              // local header
  assert.ok(zip.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02])));   // central
  assert.ok(zip.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])));   // end record
});

test('workbook contains all sheets and escapes XML', () => {
  const buf = buildXlsx([
    { name: 'One', rows: [['A&B', '<x>'], [1, 2]] },
    { name: 'Two', rows: [['only']] },
  ]);
  const text = buf.toString('latin1');
  assert.ok(text.includes('xl/worksheets/sheet1.xml'));
  assert.ok(text.includes('xl/worksheets/sheet2.xml'));
  assert.ok(text.includes('A&amp;B'));
  assert.ok(text.includes('&lt;x&gt;'));
});

test('empty rows produce valid sheet xml', () => {
  const buf = buildXlsx([{ name: 'Empty', rows: [] }]);
  assert.ok(buf.length > 0);
  assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
});
