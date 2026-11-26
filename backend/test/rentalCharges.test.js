// Rental Charges parsing and sort - no database or npm packages needed.
//   node test/rentalCharges.test.js
'use strict';
const assert = require('assert');
const { parseRentalCharges: parse, rentalSortDirection: dir } = require('../utils/assetQuery');

const cases = [
  [1500, 1500], ['1500', 1500], ['₹ 1,500/-', 1500], ['Rs. 2,450.50 per month', 2450.5],
  ['Rs.1500', 1500], ['INR 900', 900], ['0', 0], ['.5', 0.5], ['1500-2000', 1500], [1234.567, 1234.57],
  ['', null], ['   ', null], [null, null], [undefined, null], ['NA', null], ['N/A', null], ['-', null], ['nil', null],
  ['abc', undefined], ['free', undefined], ['-500', undefined], ['Rs -500', undefined], [-3, undefined],
  [NaN, undefined], [Infinity, undefined], [{}, undefined], [[1], undefined], [{ $gt: 0 }, undefined]
];
cases.forEach(([input, expected]) => {
  assert.strictEqual(parse(input), expected, `parse(${JSON.stringify(input)})`);
});

assert.strictEqual(dir({ sort: 'rentalCharges' }), 1);
assert.strictEqual(dir({ sort: '-rentalCharges' }), -1);
assert.strictEqual(dir({ sort: 'createdAt' }), 0);
assert.strictEqual(dir({ sort: { $ne: 1 } }), 0);
assert.strictEqual(dir({}), 0);

console.log(`rentalCharges: ${cases.length + 5} checks passed`);
