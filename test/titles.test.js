import test from 'node:test'
import assert from 'node:assert/strict'
import {formatTitle, titleParts} from '../src/titles.js'

const title = (file,type) => formatTitle(titleParts(file,type))
test('Monterey agency truncation and misspelling work for all three reports', () => {
  for (const type of ['Line Item','Lump Sum Item','Lump Sum Backup']) {
    for (const prefix of ['dist05-associationofmontere','dist05-associationofmonetere','monetere','montere','AMBAG','Monterey ']) {
      const file = prefix + type.toLowerCase().replaceAll(' ','') + '-20261102.pdf'
      assert.equal(title(file,type),'Monterey '+type+' 20261102')
    }
  }
})
test('use detected type and date from the basename only', () => {
  assert.equal(title('20240101/dist05-sanluisobispocouncillineitem-2026-11-02-repaired.PDF','Lump Sum Item'),'San Luis Obispo Lump Sum Item 20261102')
  assert.equal(title('dist03-sacramentoareacouncilineitem-20251013 (1).pdf','Line Item'),'Sacramento Line Item 20251013')
  assert.equal(title('West_Sacramento_Line_Item_20240229.pdf','Line Item'),'West Sacramento Line Item 20240229')
  assert.equal(title('dist06-counciloffresnocountlumpsumbackup-20261102.pdf','Lump Sum Backup'),'Fresno Lump Sum Backup 20261102')
})
test('avoid incomplete titles, invalid calendar dates or arbitrary filename text', () => {
  for (const file of ['lineitem-20261102.pdf','unrelated.pdf','Monterey Line Item 20261302.pdf',
    'Monterey Line Item 20260229.pdf','Monterey Line Item 20260101 20261102.pdf','Monterey Line Item 202611021.pdf',
    'dist05-unknownagencyfragmentlineitem-20261102.pdf','Monterey Line Item.pdf']) {
    assert.equal(title(file,'Line Item'),'')
  }
})
