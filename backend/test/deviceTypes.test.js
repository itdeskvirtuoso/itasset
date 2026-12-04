// Device type names + the "Software / Networking Device are VPEL only" rule - no database or npm packages needed.
//   node test/deviceTypes.test.js
'use strict';
const assert = require('assert');
const Q = require('../utils/assetQuery');

let checks = 0;
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); checks++; };

// One stored name per type, whatever spelling comes in (Add Asset, Edit, Excel)
[
  ['Desktop', 'Desktop'], [' desktops ', 'Desktop'], ['DESKTOP PC', 'Desktop'],
  ['Networking Device', 'Networking Device'], ['networking devices', 'Networking Device'],
  ['Network  Devices', 'Networking Device'], ['network', 'Networking Device'], ['NETWORKING', 'Networking Device'],
  ['monitors', 'Monitor'], ['Laptops', 'Laptop'], ['softwares', 'Software'],
  ['UPS', 'UPS'], ['  Switch ', 'Switch'], ['', ''], [null, ''], [undefined, '']
].forEach(([input, want]) => eq(Q.canonicalDeviceType(input), want, `canonicalDeviceType(${JSON.stringify(input)})`));

// Networking devices are VPEL only; Desktop is fine in both
eq(Q.ownershipTypeError('Desktop', 'Rental'), null);
eq(Q.ownershipTypeError('Desktop', 'VPEL'), null);
eq(Q.ownershipTypeError('Networking Device', 'VPEL'), null);
eq(Q.ownershipTypeError('Networking Device', undefined), null);
eq(Q.ownershipTypeError('Networking Device', 'Owned'), null);
assert.ok(/VPEL only/.test(Q.ownershipTypeError('Networking Device', 'Rental'))); checks++;
assert.ok(Q.ownershipTypeError('network devices', 'rental')); checks++;
assert.ok(Q.ownershipTypeError(' NETWORK ', 'Rental Agreement')); checks++;
eq(Q.ownershipTypeError('', 'Rental'), null);

// Software licences are VPEL only too (never on the Rental tab)
eq(Q.ownershipTypeError('Software', 'VPEL'), null);
eq(Q.ownershipTypeError('software', undefined), null);
assert.ok(/Software is VPEL only/.test(Q.ownershipTypeError('Software', 'Rental'))); checks++;
assert.ok(Q.ownershipTypeError(' softwares ', 'rental')); checks++;
assert.ok(Q.ownershipTypeError('SOFTWARE', 'Rental Agreement')); checks++;
eq(Q.VPEL_ONLY_TYPES.slice().sort(), ['Networking Device', 'Software']);
// Every other type can still be rented
['Laptop', 'Desktop', 'Server', 'Printer', 'Monitor', 'UPS'].forEach((t) => eq(Q.ownershipTypeError(t, 'Rental'), null, t));

// The two new dashboard cards and the device filter catch every spelling
const re = (clause) => clause.deviceType;
const desk = re(Q.categoryClause('Desktops'));
const net = re(Q.categoryClause('Networking'));
['Desktop', ' desktops ', 'DESKTOP'].forEach((t) => { assert.ok(desk.test(t), t); checks++; });
['Laptop', 'Desktop Monitor', ''].forEach((t) => { assert.ok(!desk.test(t), t); checks++; });
['Networking Device', 'network devices', 'NETWORK'].forEach((t) => { assert.ok(net.test(t), t); checks++; });
['Network Printer', 'Laptop'].forEach((t) => { assert.ok(!net.test(t), t); checks++; });
const dev = Q.buildAssetFilter({ device: 'networking device' }).deviceType;
assert.ok(dev.test('Networking Devices') && dev.test('network') && !dev.test('Laptop')); checks++;
eq(Q.buildAssetFilter({ device: 'ups' }), { deviceType: /^\s*(?:ups)\s*$/i }, 'unknown types still filter exactly');

// Option labels
eq(Q.deviceTypeLabel('networking device'), 'Networking Device');
eq(Q.deviceTypeLabel('desktops'), 'Desktop');
eq(Q.deviceTypeLabel('ups'), 'Ups');

console.log(`deviceTypes: ${checks} checks passed`);
