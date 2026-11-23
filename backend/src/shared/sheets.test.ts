import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'zlib';
import { parseCsv, parseSheet, parseXlsx, SheetError, toCsv, toXlsx, type Column } from './sheets.js';

type R = { name: string; n: number; note: string | null };
const cols: Column<R>[] = [
  { header: 'Name', value: (r) => r.name },
  { header: 'Count', value: (r) => r.n },
  { header: 'Note', value: (r) => r.note },
];
const rows: R[] = [
  { name: 'Café "Beirut", Hamra', n: 3, note: '=HYPERLINK("x")' },
  { name: 'Line\nbreak', n: 0, note: null },
];

describe('sheets', () => {
  it('CSV round trip: BOM, quotes, commas, newlines, formula neutralised then restored', () => {
    const csv = toCsv(rows, cols);
    expect(csv.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(csv.toString('utf8')).toContain(`'=HYPERLINK`);
    const back = parseCsv(csv);
    expect(back.headers).toEqual(['Name', 'Count', 'Note']);
    expect(back.rows[0]).toEqual({ Name: 'Café "Beirut", Hamra', Count: '3', Note: '=HYPERLINK("x")' });
    expect(back.rows[1].Name).toBe('Line\nbreak');
  });

  it('CSV with semicolons (Excel locale) and blank lines', () => {
    const p = parseCsv('a;b\r\n1;2\r\n\r\n3;4\r\n');
    expect(p.rows).toEqual([{ a: '1', b: '2' }, { a: '3', b: '4' }]);
  });

  it('XLSX round trip through our writer', () => {
    const x = toXlsx(rows, cols, 'Employees');
    expect(x.readUInt32LE(0)).toBe(0x04034b50);
    const back = parseXlsx(x);
    expect(back.headers).toEqual(['Name', 'Count', 'Note']);
    expect(back.rows[0]).toEqual({ Name: 'Café "Beirut", Hamra', Count: '3', Note: '=HYPERLINK("x")' });
    expect(parseSheet(x).rows).toHaveLength(2);
  });

  it('XLSX written by Excel: deflated entries and shared strings', () => {
    const files: Record<string, string> = {
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>email</t></si><si><t>a@b.co</t></si><si><r><t>Full </t></r><r><t>name</t></r></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2" t="inlineStr"><is><t>Maya &amp; Co</t></is></c></row></sheetData></worksheet>',
    };
    const entries = Object.entries(files).map(([name, text]) => ({ name, data: deflateRawSync(Buffer.from(text)) , size: Buffer.byteLength(text) }));
    const parts: Buffer[] = [];
    const central: Buffer[] = [];
    let off = 0;
    for (const e of entries) {
      const n = Buffer.from(e.name);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(8, 8);
      lh.writeUInt32LE(e.data.length, 18);
      lh.writeUInt32LE(e.size, 22);
      lh.writeUInt16LE(n.length, 26);
      parts.push(lh, n, e.data);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(8, 10);
      ch.writeUInt32LE(e.data.length, 20);
      ch.writeUInt32LE(e.size, 24);
      ch.writeUInt16LE(n.length, 28);
      ch.writeUInt32LE(off, 42);
      central.push(ch, n);
      off += 30 + n.length + e.data.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(off, 16);
    const p = parseXlsx(Buffer.concat([...parts, cd, end]));
    expect(p.headers).toEqual(['email', '', 'Full name']);
    expect(p.rows).toEqual([{ email: 'a@b.co', 'Full name': 'Maya & Co' }]);
  });

  it('refuses empty files, row overflow, .xls and garbage', () => {
    expect(() => parseCsv('')).toThrow(SheetError);
    expect(() => parseCsv('h\n1\n2\n3', 2)).toThrow(/at most 2/);
    expect(() => parseSheet(Buffer.from('abc'), 'old.xls')).toThrow(/xls/);
    expect(() => parseXlsx(Buffer.from('PK not really a zip'))).toThrow(SheetError);
  });
});
