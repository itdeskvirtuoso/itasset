const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Asset = require('../models/Asset');
const multer = require('multer');
const XLSX = require('xlsx');
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/roleCheck');
const { toStr, pick, sendError } = require('../utils/security');
const {
  ownershipFilter, buildAssetFilter, pageParams, categoryClause, warrantyClause, LIST_SORT, deviceTypeLabel,
  parseRentalCharges, rentalSortDirection, canonicalDeviceType, ownershipTypeError, DEVICE_TYPES, VPEL_ONLY_TYPES,
  escapeRegex: escapeRegexText
} = require('../utils/assetQuery');
const { logActivity } = require('../utils/audit');
const { notifyRemarkChange } = require('../utils/notify');

// Work History: "Status: In Stock -> In Use | Rental Charges: — -> 1500"
const AUDIT_FIELDS = {
  assetTagNumber: 'Asset Tag', serialNumber: 'Serial', deviceType: 'Device Type', make: 'Make', model: 'Model',
  status: 'Status', assignedToName: 'Employee', employeeId: 'Emp ID', vendorName: 'Manager', ownership: 'Ownership',
  rentalCharges: 'Rental Charges', purchaseDate: 'In/Purchase Date', warrantyEndDate: 'Out/Warranty Date', remark: 'Remark'
};
const auditValue = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  if (v instanceof Date) return isNaN(v) ? '—' : v.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  return String(v);
};
function assetChanges(before, after) {
  return Object.keys(AUDIT_FIELDS)
    .filter((k) => auditValue(before[k]) !== auditValue(after[k]))
    .map((k) => `${AUDIT_FIELDS[k]}: ${auditValue(before[k])} → ${auditValue(after[k])}`)
    .join(' | ');
}

router.use(auth);

// Fields a client may set on an asset; everything else (_id, timestamps, ...) is ignored
const ASSET_FIELDS = [
  'assetTagNumber', 'serialNumber', 'deviceType', 'make', 'softwareCategory', 'model',
  'processor', 'generation', 'ram', 'storage', 'os', 'macAddress', 'ownership', 'vendorName',
  'purchaseDate', 'warrantyEndDate', 'status', 'assignedToName', 'employeeId', 'assignedBy', 'remark',
  'rentalCharges'
];

// Whitelisted body for create/update, with Rental Charges cleaned up:
//   "₹ 1,500/-" -> 1500, blank -> null, junk -> a 400 the user can fix.
// Only Rental assets carry a charge: saving an asset as VPEL clears it.
// Device Type is stored under its one name ("desktops" -> "Desktop", "Network Devices" -> "Networking Device").
function assetBody(body) {
  const data = pick(body, ASSET_FIELDS);
  if (typeof data.deviceType === 'string') data.deviceType = canonicalDeviceType(data.deviceType);
  if (Object.prototype.hasOwnProperty.call(data, 'rentalCharges')) {
    const amount = parseRentalCharges(data.rentalCharges);
    if (amount === undefined) {
      const err = new Error('Rental Charges must be an amount, e.g. 1500 or 2450.50.');
      err.status = 400;
      throw err;
    }
    data.rentalCharges = amount;
  }
  if (Object.prototype.hasOwnProperty.call(data, 'ownership') && !/rent/i.test(String(data.ownership || ''))) {
    data.rentalCharges = null;
  }
  return data;
}

// assetBody() errors are the user's to fix; everything else goes through sendError()
function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

// Software and networking devices are VPEL only. `current` is the saved asset (for an edit that changes
// just one of the two fields); a new asset with no ownership sent is VPEL (schema default).
function checkOwnershipType(data, current = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(data, k);
  const deviceType = has('deviceType') ? data.deviceType : current.deviceType;
  const ownership = has('ownership') ? data.ownership : (current.ownership || 'VPEL');
  const message = ownershipTypeError(deviceType, ownership);
  if (message) throw badRequest(message);
}

// Matches every spelling of a VPEL-only type (used to keep them out of Rental bulk updates)
const VPEL_ONLY_TYPE_RE = new RegExp('^\\s*(?:' +
  VPEL_ONLY_TYPES.flatMap((t) => DEVICE_TYPES[t]).map(escapeRegexText).join('|') + ')\\s*$', 'i');

function sendAssetError(res, err, context) {
  if (err && err.status === 400) return res.status(400).json({ message: err.message });
  return sendError(res, err, context);
}

// Kept in memory and parsed straight from the buffer: no temp files to clean up,
// and the uploaded file name never touches a disk path
const IMPORT_MAX_BYTES = 50 * 1024 * 1024; // a 1-lakh-row register can be 25-30 MB uncompressed
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMPORT_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || '').toLowerCase();
    if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only .xlsx, .xls, and .csv files are allowed'));
    }
  }
});

function receiveImportFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 50 MB).' : err.message;
    res.status(400).json({ message });
  });
}

// Sheets to skip during import
const SKIP_SHEETS = ['summary', 'o365 user list', 'o365', 'user list'];

// Header cell -> lowercase letters/digits only ("Serial No." -> "serialno")
const normalizeHeader = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
const BLANK_CELLS = new Set(['NA', 'N/A', '-']);
const cleanCell = (val) => (typeof val === 'string' && BLANK_CELLS.has(val.trim().toUpperCase()) ? '' : val);

// Exact header names win. A partial match ("warrantyvalidupto" contains "warranty") is only tried
// for names of 5+ letters, so short names like "id", "os", "ram" or "end" can't grab unrelated
// columns such as "Valid Date", "Cost", "Program" or "Vendor Name". Pass fuzzyNames to narrow it further.
const FUZZY_MIN_LENGTH = 5;
function findColumnValue(row, exactNames, fuzzyNames = exactNames.filter((n) => n.length >= FUZZY_MIN_LENGTH)) {
  const headers = Object.keys(row).map((key) => ({ key, norm: normalizeHeader(key) }));
  for (const name of exactNames) {
    const hit = headers.find((h) => h.norm === name);
    if (hit) return cleanCell(row[hit.key]);
  }
  for (const name of fuzzyNames) {
    const hit = headers.find((h) => h.norm.includes(name));
    if (hit) return cleanCell(row[hit.key]);
  }
  return undefined;
}

// Excel serial number, Date cell, or text such as "15.04.2026 to 14/04/2027"
function parseExcelDate(val, preferLast = false) {
  if (val === undefined || val === null || val === '') return undefined;
  if (val instanceof Date) return isNaN(val.getTime()) ? undefined : val;
  if (typeof val === 'number') {
    const d = XLSX.SSF.parse_date_code(val);
    return d ? new Date(d.y, d.m - 1, d.d) : undefined;
  }

  let text = String(val).trim();

  // Fix common typos in Indian/English spelling of months
  text = text.replace(/saptember/gi, 'september')
    .replace(/augest/gi, 'august')
    .replace(/febuary/gi, 'february');

  // Extract dates using regex DD.MM.YYYY or DD/MM/YYYY
  const matches = [...text.matchAll(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/g)];
  if (matches.length > 0) {
    const match = preferLast ? matches[matches.length - 1] : matches[0];
    return new Date(parseInt(match[3], 10), parseInt(match[2], 10) - 1, parseInt(match[1], 10));
  }

  // Try splitting by 'to' (e.g., '15 April 2026 to 14 April 2027')
  if (text.toLowerCase().includes(' to ')) {
    const parts = text.toLowerCase().split(' to ');
    text = preferLast ? parts[parts.length - 1].trim() : parts[0].trim();
  }

  // Clean up random text
  text = text.replace(/next renew in /gi, '').trim();

  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? undefined : parsed;
}

// Sheet status text -> schema status. Negative phrases are checked first:
// "Not Working" is a repair, "Inactive" is stock.
function mapStatus(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const s = raw.toLowerCase();
  if (/not\s*working|repair|faulty|defective/.test(s)) return 'Under Repair';
  if (/scrap/.test(s)) return 'Scrapped';
  if (/damage/.test(s)) return 'Damaged';
  if (/lost|missing|stolen/.test(s)) return 'Lost';
  if (/return/.test(s)) return 'Returned';
  if (/inactive|in\s*stock|stock|spare|available|unused/.test(s)) return 'In Stock';
  if (/active|in\s*use|working|assigned|allocated/.test(s)) return 'In Use';
  return null;
}

// Two buckets only: anything that isn't rented belongs to VPEL.
function mapOwnership(raw) {
  const value = String(raw || '').trim().toLowerCase();
  return value.includes('rent') ? 'Rental' : 'VPEL';
}

// ownershipFilter() lives in utils/assetQuery.js, shared with the list screens.

function mapRowToAsset(row, sheetDeviceType) {
  const assetTagNumber = findColumnValue(row, ['assettag', 'tagno', 'tagnumber', 'assetno']) || '';
  const serialNumber = findColumnValue(row, ['serialnumber', 'serialno', 'assetsrno', 'assetserial', 'key', 'licensekey', 'serialkey']) || '';
  let make = findColumnValue(row, ['make', 'brand', 'manufacturer']) || '';
  let model = findColumnValue(row, ['model', 'modelno', 'modelnumber', 'softwarename', 'software'], ['modelno', 'modelnumber', 'softwarename', 'software']) || '';

  // Handle combined 'Make & Model' column
  if (!make && !model) {
    const combined = findColumnValue(row, ['makemodel', 'makeandmodel']) || '';
    if (combined) {
      // First word as make, rest as model
      const parts = String(combined).trim().split(/\s+/);
      if (parts.length >= 2) {
        make = parts[0];
        model = parts.slice(1).join(' ');
      } else {
        model = String(combined).trim();
      }
    }
  }
  const processor = findColumnValue(row, ['processor', 'cpu']) || '';
  const generation = findColumnValue(row, ['generation', 'gen']) || '';
  const ram = findColumnValue(row, ['ram', 'memory']) || '';
  const storage = findColumnValue(row, ['storage', 'hdd', 'ssd', 'harddisk']) || '';
  const os = findColumnValue(row, ['os', 'operatingsystem']) || '';
  const employeeId = findColumnValue(row, ['employeeid', 'empid', 'empcode', 'employeecode', 'id']) || '';
  const ownership = findColumnValue(row, ['ownership', 'owner', 'vpelrental', 'rentalagreement', 'company', 'organization']) || '';
  // Manager Name. Stored in the vendorName field (the Asset Master "Vendor Name" box became
  // "Manager Name"), so old "Vendor Name" sheets still land in the same place.
  // "Reporting To Manager" is NOT matched here - that header already means the user name.
  const vendorName = findColumnValue(row,
    ['managername', 'manager', 'reportingmanager', 'vendorname', 'vendor', 'supplier'],
    ['managername', 'reportingmanager', 'vendorname']) || '';
  const assignedToName = findColumnValue(row, ['username', 'assignedto', 'assignname', 'reportingtomanager', 'employeename', 'empname']) || '';
  const assignedBy = findColumnValue(row, ['assignedby', 'admin', 'givenby']) || '';
  const softwareCategory = findColumnValue(row, ['softwarecategory', 'category', 'softwaretype']) || '';
  const remark = findColumnValue(row, ['remark', 'remarks', 'notes', 'note']) || '';
  // Rental Charges: "Rental Charges", "Rent", "Monthly Rent", "Rent Amount", "Rental Cost" ...
  // A plain "Rental" column is NOT matched - in older sheets that is the VPEL/Rental flag.
  const rentalRaw = findColumnValue(row,
    ['rentalcharges', 'rentalcharge', 'rentcharges', 'rentcharge', 'rent', 'monthlyrent', 'rentamount',
      'rentalamount', 'rentalcost', 'rentalprice', 'rentpermonth', 'rentalpermonth'],
    ['rentalcharge', 'rentcharge', 'monthlyrent', 'rentamount', 'rentalamount', 'rentalcost', 'rentalprice', 'rentpermonth']);
  const parsedRental = parseRentalCharges(rentalRaw);
  const rentalCharges = parsedRental === undefined ? null : parsedRental;

  // Parse dates
  // "In Date" (Add Asset form label) is matched exactly only, so "Join Date" can't be taken for it
  const purchaseDate = parseExcelDate(findColumnValue(row,
    ['purchasedate', 'dateofpurchase', 'purchaseon', 'start', 'assigndate', 'indate', 'inwarddate'],
    ['purchasedate', 'dateofpurchase', 'purchaseon', 'start', 'assigndate']), false);
  // "Out Date" = when a rented asset goes back (same field as the warranty end date)
  let warrantyEndDate = parseExcelDate(findColumnValue(row, ['warrantyenddate', 'warrantyend', 'amcend', 'amcenddate', 'expire', 'expiry', 'renew', 'renewal', 'end', 'validdate', 'outdate', 'amcvalidupto', 'warrantyvalidupto', 'warrantyupto', 'amcupto', 'warranty']), true);

  // Fallback for the Software sheet where dates are written in the Remark column
  if (!warrantyEndDate && remark) {
    warrantyEndDate = parseExcelDate(remark, true);
  }

  // Device type from a column, else the sheet name. "device" alone must match exactly,
  // otherwise a "Device Condition" column would become the type.
  let deviceType = findColumnValue(row, ['devicetype', 'device', 'type', 'assettype'], ['devicetype', 'assettype']) || sheetDeviceType || '';
  deviceType = String(deviceType).trim();

  // If deviceType is generic ('Sheet1') or missing, check if it's Software
  const hasSoftwareCol = Object.keys(row).some((k) => normalizeHeader(k).includes('software'));
  if ((!deviceType || deviceType.toLowerCase().startsWith('sheet')) && hasSoftwareCol) {
    deviceType = 'Software';
  }

  // Status from the sheet; without one, an assigned device is in use
  const finalAssignedToName = String(assignedToName).trim();
  let assetStatus = mapStatus(findColumnValue(row, ['status', 'state', 'condition']));
  if (!assetStatus) {
    assetStatus = finalAssignedToName ? 'In Use' : 'In Stock';
  }

  return {
    assetTagNumber: String(assetTagNumber).trim(),
    serialNumber: String(serialNumber).trim() || 'N/A',
    deviceType: canonicalDeviceType(deviceType),
    make: String(make).trim(),
    model: String(model).trim(),
    processor: String(processor).trim(),
    generation: String(generation).trim(),
    ram: String(ram).trim(),
    storage: String(storage).trim(),
    os: String(os).trim(),
    // A row with a Rental Charge but no ownership written is a rented asset
    ownership: String(ownership).trim() ? mapOwnership(ownership) : (rentalCharges !== null ? 'Rental' : 'VPEL'),
    vendorName: String(vendorName).trim(),
    purchaseDate,
    warrantyEndDate,
    status: assetStatus,
    assignedToName: finalAssignedToName,
    employeeId: String(employeeId).trim(),
    assignedBy: String(assignedBy).trim(),
    softwareCategory: String(softwareCategory).trim(),
    remark: String(remark).trim(),
    rentalCharges
  };
}

// POST import Excel
router.post('/import', checkPermission('assets.html'), receiveImportFile, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    let workbook;
    try {
      workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
    } catch (err) {
      return res.status(400).json({ message: 'The file could not be read. Make sure it is a valid Excel or CSV file.' });
    }
    const allAssets = [];
    const sheetResults = {};
    let rentalVpelOnlyRejected = 0; // Software / Networking Device rows marked Rental: not imported (VPEL only)
    const importStamp = Date.now().toString(36).toUpperCase();
    let autoTagSeq = 0;

    for (const sheetName of workbook.SheetNames) {
      // Skip summary/user list sheets
      if (SKIP_SHEETS.some((s) => sheetName.toLowerCase().includes(s))) {
        sheetResults[sheetName] = { status: 'skipped', reason: 'Non-data sheet' };
        continue;
      }

      // Determine device type from sheet name
      const typeMap = {
        'laptop': 'Laptop', 'laptops': 'Laptop',
        'desktop': 'Desktop', 'desktops': 'Desktop',
        'monitor': 'Monitor', 'monitors': 'Monitor',
        'server': 'Server', 'servers': 'Server',
        'printer': 'Printer', 'printers': 'Printer',
        'keyboard': 'Keyboard', 'keyboards': 'Keyboard',
        'mouse': 'Mouse', 'mice': 'Mouse',
        'networking': 'Networking Device', 'networking devices': 'Networking Device', 'network': 'Networking Device',
        'networking device': 'Networking Device', 'network devices': 'Networking Device', 'network device': 'Networking Device',
        'software': 'Software', 'softwares': 'Software'
      };
      const sheetDeviceType = typeMap[sheetName.trim().toLowerCase()] || canonicalDeviceType(sheetName);

      const sheet = workbook.Sheets[sheetName];

      // Dynamically find the actual header row (skip decorative title rows)
      const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
      let headerRowIndex = 0;
      for (let i = 0; i < Math.min(rawRows.length, 20); i++) {
        const rowData = rawRows[i];
        if (Array.isArray(rowData)) {
          const rowStr = rowData.join('').toLowerCase().replace(/[^a-z0-9]/g, '');
          // If the row contains multiple common asset headers, it's the header row
          const keywords = ['assettag', 'serial', 'device', 'model', 'make', 'software', 'username', 'department', 'macaddress', 'srno'];
          const matchCount = keywords.filter((k) => rowStr.includes(k)).length;
          if (matchCount >= 2) {
            headerRowIndex = i;
            break;
          }
        }
      }

      const rows = XLSX.utils.sheet_to_json(sheet, { range: headerRowIndex, defval: '' });

      if (rows.length > 0) {
        // Check if the first row is actually a sub-header row (e.g. 'Start', 'End', 'HDD' under merged cells)
        const firstRowVals = Object.values(rows[0]).map((v) => String(v).trim().toLowerCase());
        const subHeaderWords = ['start', 'end', 'hdd', 'ram', 'license key', 'assign date', 'valid date', 'key'];
        const isSubHeader = subHeaderWords.some((w) => firstRowVals.includes(w));

        if (isSubHeader) {
          const subHeaderRow = rows.shift(); // Remove it from data rows
          // Remap all subsequent rows to include the sub-header names in their keys
          for (let r = 0; r < rows.length; r++) {
            const newRow = {};
            for (const key of Object.keys(rows[r])) {
              const newKey = subHeaderRow[key] && typeof subHeaderRow[key] === 'string' ? subHeaderRow[key] : key;
              newRow[newKey] = rows[r][key];
            }
            rows[r] = newRow;
          }
        }
      }

      let sheetCount = 0;
      const sheetSkippedReasons = [];
      for (const row of rows) {
        const asset = mapRowToAsset(row, sheetDeviceType);
        if (asset.ownership !== 'Rental') asset.rentalCharges = null; // only Rental assets carry a charge

        // Auto-generate missing asset tags (required by DB schema)
        const tag = asset.assetTagNumber;
        if (!tag || tag === 'undefined' || tag.toUpperCase() === 'NA' || tag === 'N/A' || tag === '-') {
          if (asset.serialNumber && asset.serialNumber !== 'N/A') {
            asset.assetTagNumber = asset.serialNumber; // Use serial or product key as tag
          } else if (asset.make || asset.model || asset.assignedToName) {
            const prefix = asset.deviceType ? asset.deviceType.substring(0, 3).toUpperCase() : 'AST';
            // Unique per import: a random number used to repeat (about 4,900 clashes in 1 lakh rows),
            // and every clash was silently dropped as a "duplicate".
            asset.assetTagNumber = `AUTO-${prefix}-${importStamp}-${String(++autoTagSeq).padStart(6, '0')}`;
          } else {
            sheetSkippedReasons.push('Row empty (no serial, make, model, or username)');
            continue; // Skip completely empty rows
          }
        }

        // Skip rows without device type
        if (!asset.deviceType || asset.deviceType === 'undefined') {
          sheetSkippedReasons.push('Missing deviceType');
          continue;
        }
        // Software and networking devices are VPEL only: a row marked Rental is reported, not imported
        if (ownershipTypeError(asset.deviceType, asset.ownership)) {
          sheetSkippedReasons.push(`${canonicalDeviceType(asset.deviceType)} marked Rental (VPEL only)`);
          rentalVpelOnlyRejected++;
          continue;
        }
        allAssets.push(asset);
        sheetCount++;
      }
      sheetResults[sheetName] = { status: 'parsed', rows: sheetCount, skippedReasons: [...new Set(sheetSkippedReasons)].slice(0, 3) };
    }

    const rentalVpelOnlyNote = rentalVpelOnlyRejected
      ? `${rentalVpelOnlyRejected} Software / Networking Device row(s) marked Rental were not imported - software and networking devices are VPEL only. Change their Ownership to VPEL and import again.`
      : '';
    if (allAssets.length === 0) {
      return res.status(400).json({
        message: rentalVpelOnlyNote ? `No valid asset data found in the file. ${rentalVpelOnlyNote}` : 'No valid asset data found in the file',
        sheetResults, failed: rentalVpelOnlyRejected
      });
    }

    // Insert in batches of 1000 with ordered: false, so one duplicate never stops the rest,
    // a 1-lakh-row file doesn't sit in one giant request, and the counts stay exact.
    const IMPORT_BATCH = 1000;
    let imported = 0;
    let skipped = 0;
    let failed = rentalVpelOnlyRejected;
    const errors = rentalVpelOnlyNote ? [rentalVpelOnlyNote] : [];

    for (let start = 0; start < allAssets.length; start += IMPORT_BATCH) {
      const batch = allAssets.slice(start, start + IMPORT_BATCH);
      try {
        const result = await Asset.insertMany(batch, { ordered: false });
        imported += result.length;
        skipped += batch.length - result.length;
      } catch (err) {
        if (err.code === 11000 || (err.writeErrors && err.writeErrors.length)) {
          const writeErrors = err.writeErrors || [];
          const dupeErrors = writeErrors.filter((e) => (e.err ? e.err.code : e.code) === 11000);
          const otherErrors = writeErrors.filter((e) => (e.err ? e.err.code : e.code) !== 11000);
          const insertedNow = err.insertedDocs ? err.insertedDocs.length
            : (err.result && typeof err.result.insertedCount === 'number' ? err.result.insertedCount
              : batch.length - writeErrors.length);
          imported += insertedNow;
          skipped += dupeErrors.length;
          failed += otherErrors.length;
          if (otherErrors.length > 0 && errors.length < 5) {
            errors.push(...otherErrors.slice(0, 5 - errors.length).map((e) => (e.err && e.err.errmsg) || e.errmsg || 'Unknown error'));
          }
        } else if (err.name === 'ValidationError' || err.name === 'CastError') {
          // A bad row (e.g. an unknown status) - count it and keep importing the other batches
          failed += batch.length;
          if (errors.length < 5) errors.push(err.message);
        } else {
          throw err;
        }
      }
    }

    // Rental Charges for assets that are ALREADY in the register. The inserts above skip an
    // existing Asset Tag as a duplicate, so a register exported, priced in Excel and imported
    // back would otherwise lose every price. Here each Rental row that carries a price sets
    // that price on the asset with the same tag (nothing else on it changes; a blank price
    // never clears one). Rows just inserted already have their price, so they count as unchanged.
    const priced = new Map(); // tag -> price (the last row for a tag wins, like Excel reads top-down)
    allAssets.forEach((a) => {
      if (a.ownership === 'Rental' && typeof a.rentalCharges === 'number' && a.assetTagNumber) {
        priced.set(a.assetTagNumber, a.rentalCharges);
      }
    });
    let rentalUpdated = 0;
    const pricedOps = [...priced.entries()].map(([tag, price]) => ({
      updateOne: {
        // Software / a networking device already in the register stays VPEL, even if a Rental row reuses its tag
        filter: { assetTagNumber: tag, deviceType: { $not: VPEL_ONLY_TYPE_RE } },
        update: { $set: { rentalCharges: price, ownership: 'Rental' } }
      }
    }));
    for (let start = 0; start < pricedOps.length; start += IMPORT_BATCH) {
      const result = await Asset.bulkWrite(pricedOps.slice(start, start + IMPORT_BATCH), { ordered: false });
      rentalUpdated += result.modifiedCount || 0;
    }

    logActivity(req, 'asset.import', (req.file && req.file.originalname) || 'Excel file',
      `${imported} imported, ${skipped} duplicates skipped, ${failed} failed` + (priced.size ? `, ${rentalUpdated} rental prices changed` : ''));
    res.json({
      message: `Import complete! ${imported} assets imported, ${skipped} duplicates skipped, ${failed} failed.` +
        (priced.size ? ` Rental Charges: ${priced.size} priced rows read, ${rentalUpdated} prices changed in the database.` : ''),
      imported,
      skipped,
      failed,
      rentalUpdated,
      rentalPriced: priced.size,
      totalProcessed: allAssets.length,
      sheetResults,
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (err) {
    sendError(res, err, 'assets/import');
  }
});

// GET search assets
router.get('/search', async (req, res) => {
  try {
    const query = toStr(req.query.q);
    if (!query) return res.json([]);

    // Remove spaces and hyphens from the query to make it ultra-robust for asset tags
    // e.g. "R E 111" or "re-111" becomes "re111"
    const robustQuery = query.replace(/[\s-]/g, '');

    // Match the typed text literally: "(", "+" or "*" must not break (or bend) the regex
    const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regexOriginal = new RegExp(escapeRegex(query), 'i');
    const regexRobust = new RegExp(escapeRegex(robustQuery || query), 'i');

    // Search across multiple fields
    const searchQuery = {
      $or: [
        { assetTagNumber: { $in: [regexOriginal, regexRobust] } },
        { serialNumber: { $in: [regexOriginal, regexRobust] } },
        { deviceType: regexOriginal },
        { make: regexOriginal },
        { model: regexOriginal },
        { assignedToName: regexOriginal },
        { employeeId: regexOriginal },
        { vendorName: regexOriginal } // Manager Name
      ]
    };

    Object.assign(searchQuery, ownershipFilter(req.query.ownership));

    const assets = await Asset.find(searchQuery).limit(10).select('assetTagNumber serialNumber deviceType make model status assignedToName employeeId vendorName').lean();

    res.json(assets);
  } catch (err) {
    sendError(res, err, 'assets/search');
  }
});

// Fields the list screens show (keeps each page small)
const LIST_FIELDS = 'assetTagNumber serialNumber deviceType make model softwareCategory purchaseDate warrantyEndDate ' +
  'remark status assignedToName employeeId vendorName ownership rentalCharges createdAt updatedAt';
const LIST_PROJECTION = Object.fromEntries(LIST_FIELDS.split(' ').map((f) => [f, 1]));

// Sum of Rental Charges behind a list (the Rental card pop-ups show it next to the count)
async function rentalChargesSummary(filter) {
  const [row] = await Asset.aggregate([
    { $match: filter },
    { $group: {
      _id: null,
      sum: { $sum: { $ifNull: ['$rentalCharges', 0] } },
      priced: { $sum: { $cond: [{ $isNumber: '$rentalCharges' }, 1, 0] } }
    } }
  ]);
  return { sum: row ? Math.round(row.sum * 100) / 100 : 0, priced: row ? row.priced : 0 };
}

// GET assets.
//   With ?page= (or ?limit=): one page, filtered on the server ->
//     { items, total, page, limit, pages }
//   Filters: ownership, category, status, device, warranty, day, month, year, tz, q (see utils/assetQuery.js)
//   sort=rentalCharges | -rentalCharges: by Rental Charges (blanks last); default newest first
//   rentalTotal=1: also returns rentalCharges { sum, priced } for the whole filtered set
//   Without paging params: the old full list, kept only so an old browser tab keeps working.
router.get('/', async (req, res) => {
  try {
    if (req.query.page !== undefined || req.query.limit !== undefined) {
      const filter = buildAssetFilter(req.query);
      const { page, limit, skip } = pageParams(req.query);
      const direction = rentalSortDirection(req.query);
      const pageQuery = direction
        // Blank charges sort after every real amount in both directions
        ? Asset.aggregate([
          { $match: filter },
          { $addFields: { _rentKey: { $ifNull: ['$rentalCharges', direction === 1 ? Number.MAX_SAFE_INTEGER : -1] } } },
          { $sort: { _rentKey: direction, createdAt: -1, _id: -1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: LIST_PROJECTION }
        ])
        : Asset.find(filter).sort(LIST_SORT).skip(skip).limit(limit).select(LIST_FIELDS).lean();
      const [total, items, rentalCharges] = await Promise.all([
        Asset.countDocuments(filter),
        pageQuery,
        req.query.rentalTotal === '1' ? rentalChargesSummary(filter) : null
      ]);
      const body = { items, total, page, limit, pages: Math.max(Math.ceil(total / limit), 1) };
      if (rentalCharges) body.rentalCharges = rentalCharges;
      return res.json(body);
    }

    const filters = {};
    const status = toStr(req.query.status);
    const deviceType = toStr(req.query.deviceType);
    if (status) filters.status = status;
    if (deviceType) filters.deviceType = deviceType;
    Object.assign(filters, ownershipFilter(req.query.ownership));

    const assets = await Asset.find(filters).sort(LIST_SORT).lean();
    res.json(assets);
  } catch (err) {
    sendError(res, err, 'assets/list');
  }
});

// GET filter options for a list screen: device types and statuses that exist in the
// ownership scope (and KPI card), plus how many assets that scope holds in total.
router.get('/facets', async (req, res) => {
  try {
    const scope = { ...ownershipFilter(req.query.ownership) };
    const category = categoryClause(toStr(req.query.category));
    const match = category ? { $and: [scope, category] } : scope;

    const [total, typeGroups, statuses] = await Promise.all([
      Asset.countDocuments(match),
      Asset.aggregate([
        { $match: match },
        { $group: { _id: { $toLower: { $trim: { input: { $toString: { $ifNull: ['$deviceType', ''] } } } } }, count: { $sum: 1 } } }
      ]),
      Asset.distinct('status', match)
    ]);

    // Spellings of one type ("monitor" / "monitors") are one option with one count
    const folded = new Map();
    typeGroups.filter((g) => typeof g._id === 'string' && g._id).forEach((g) => {
      const value = canonicalDeviceType(g._id).toLowerCase();
      folded.set(value, (folded.get(value) || 0) + g.count);
    });
    const deviceTypes = [...folded.entries()]
      .map(([value, count]) => ({ value, label: deviceTypeLabel(value), count }))
      .sort((a, b) => a.label.localeCompare(b.label));

    res.json({ total, deviceTypes, statuses: statuses.filter(Boolean) });
  } catch (err) {
    sendError(res, err, 'assets/facets');
  }
});

// GET warranty KPI counts for the ownership scope (counted by MongoDB, nothing downloaded)
router.get('/warranty-stats', async (req, res) => {
  try {
    const scope = ownershipFilter(req.query.ownership);
    const now = new Date();
    const withScope = (clause) => ({ $and: [scope, clause] });
    const [total, expired, expiring, valid, noDate] = await Promise.all([
      Asset.countDocuments(scope),
      Asset.countDocuments(withScope(warrantyClause('expired', now))),
      Asset.countDocuments(withScope(warrantyClause('expiring', now))),
      Asset.countDocuments(withScope(warrantyClause('valid', now))),
      Asset.countDocuments(withScope(warrantyClause('no-date', now)))
    ]);
    res.json({ total, expired, expiring, valid, noDate, generatedAt: now });
  } catch (err) {
    sendError(res, err, 'assets/warranty-stats');
  }
});

// GET every asset matching the same filters as the list, for Excel/PDF export.
// Streamed straight from a database cursor, so even 1 lakh rows never sit in server memory
// all at once and other users' requests keep being answered while it runs.
const EXPORT_FIELDS = 'assetTagNumber serialNumber deviceType make model purchaseDate warrantyEndDate ' +
  'remark status assignedToName employeeId vendorName ownership rentalCharges';

// Export needs the access for where it is started from: ?from=dashboard (the card pop-ups)
// -> "Export Excel (Dashboard)", anything else (Reports) -> "Export Excel / PDF (Reports)".
// Super Admin always passes.
function exportPermission(req, res, next) {
  const need = toStr(req.query.from) === 'dashboard' ? 'export_dashboard' : 'export_reports';
  return checkPermission(need)(req, res, next);
}

router.get('/export', exportPermission, async (req, res) => {
  const filter = buildAssetFilter(req.query);
  let started = false;
  try {
    const cursor = Asset.find(filter).sort(LIST_SORT).select(EXPORT_FIELDS).lean().cursor({ batchSize: 2000 });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    let first = true;
    let count = 0;
    for await (const doc of cursor) {
      if (!started) { res.write('['); started = true; }
      const chunk = (first ? '' : ',') + JSON.stringify(doc);
      first = false;
      count += 1;
      if (!res.write(chunk)) await new Promise((resolve) => res.once('drain', resolve));
    }
    res.end(started ? ']' : '[]');
    // Work History: what was exported, with which filters
    const used = ['ownership', 'category', 'status', 'device', 'warranty', 'day', 'month', 'year', 'q', 'rent']
      .filter((k) => req.query[k]).map((k) => `${k}=${String(req.query[k]).slice(0, 40)}`);
    logActivity(req, 'asset.export', `${count} assets`, used.length ? `Filters: ${used.join(', ')}` : 'Whole register');
  } catch (err) {
    if (!started) return sendError(res, err, 'assets/export');
    console.error('[assets/export]', err);
    res.destroy(err); // the browser sees a failed download instead of a cut-off file
  }
});

// GET dashboard statistics
router.get('/dashboard-stats', async (req, res) => {
  try {
    const baseFilter = ownershipFilter(req.query.ownership);

    // Live 6-month trend of assets added (current month + 5 before), bucketed by calendar
    // year AND month. Months are built from day 1, so "31 Aug minus 6 months" can't overflow.
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({
        key: `${month.getFullYear()}-${month.getMonth()}`,
        label: `${monthNames[month.getMonth()]} ${String(month.getFullYear()).slice(-2)}`
      });
    }
    const monthStarts = [];
    for (let i = 5; i >= -1; i--) monthStarts.push(new Date(now.getFullYear(), now.getMonth() - i, 1));

    // Aggregations for charts. Every bucket also carries its Rental count, so the dashboard
    // can show the VPEL + Rental split behind each number. The split uses exactly the same
    // rule as ownershipFilter() above - anything that is not 'Rental' is VPEL - so legacy
    // rows ('Owned', 'VIRTUOSO', blank) land in VPEL and vpel + rental always equals count.
    const rentalSum = { $sum: { $cond: [{ $eq: ['$ownership', 'Rental'] }, 1, 0] } };

    // SPEED: every query below is independent, so all of them go to MongoDB at the same time.
    // They used to run in 6 waves one after another; on a server far from the database each
    // wave costs a full network round trip, which is what made the deployed dashboard slow.
    const [
      totalAssets, inUse, inStock,
      ownedTotal, rentalTotal,
      rentalCharges,
      deviceTypeGroups, statusGroups,
      recentActivities,
      addedCounts
    ] = await Promise.all([
      Asset.countDocuments(baseFilter),
      Asset.countDocuments({ ...baseFilter, status: 'In Use' }),
      Asset.countDocuments({ ...baseFilter, status: 'In Stock' }),
      // Counts for the ownership tabs. Always measured across the whole collection
      // (not the selected scope) and split so that vpel + rental === total.
      Asset.countDocuments({}),
      Asset.countDocuments({ ownership: 'Rental' }),
      // Rental Charges of every Rental asset in the selected scope (0 on the VPEL tab)
      rentalChargesSummary({ $and: [baseFilter, { ownership: 'Rental' }] }),
      // Case- and space-insensitive, so "Laptop", "LAPTOP" and " laptop" count as one type
      Asset.aggregate([
        { $match: baseFilter },
        { $project: { ownership: 1, type: { $trim: { input: { $toString: { $ifNull: ['$deviceType', ''] } } } } } },
        { $group: { _id: { $toLower: '$type' }, count: { $sum: 1 }, rental: rentalSum, variants: { $addToSet: '$type' } } },
        { $sort: { count: -1 } }
      ]),
      Asset.aggregate([
        { $match: baseFilter },
        { $group: { _id: '$status', count: { $sum: 1 }, rental: rentalSum } }
      ]),
      Asset.find(baseFilter).sort({ updatedAt: -1 }).limit(5)
        .select('assetTagNumber deviceType status updatedAt').lean(),
      // One count per month (uses the createdAt index) instead of loading every new asset
      Promise.all(months.map((m, i) =>
        Asset.countDocuments({ ...baseFilter, createdAt: { $gte: monthStarts[i], $lt: monthStarts[i + 1] } })))
    ]);
    const ownershipCounts = { total: ownedTotal, rental: rentalTotal, vpel: ownedTotal - rentalTotal };

    // Display name: keep a mixed-case spelling if one exists ("Laptop"), short codes upper-case
    // ("UPS"), otherwise title-case ("MONITOR" -> "Monitor"). Blank / NA types become "Unspecified".
    const BLANK_TYPES = new Set(['', 'na', 'n/a', '-', 'null', 'undefined']);
    const typeLabel = (key, variants) => {
      if (DEVICE_TYPES[canonicalDeviceType(key)]) return canonicalDeviceType(key); // "Networking Device", "Desktop"
      const mixed = variants.find((v) => v !== v.toUpperCase() && v !== v.toLowerCase());
      if (mixed) return mixed;
      if (key.length <= 3) return key.toUpperCase();
      return key.replace(/\b\w/g, (ch) => ch.toUpperCase());
    };
    const splitOf = (count, rental) => {
      const safeRental = Math.min(Math.max(Number(rental) || 0, 0), count);
      return { count, rental: safeRental, vpel: count - safeRental };
    };
    const assetsByDeviceType = [];
    let unspecifiedCount = 0;
    let unspecifiedRental = 0;
    // Spellings of one type ("desktop" / "desktops", "network devices" / "networking device")
    // become one slice, so a card and the chart always count the same rows
    const typeBuckets = new Map();
    deviceTypeGroups.forEach((group) => {
      const key = BLANK_TYPES.has(group._id) ? group._id : canonicalDeviceType(group._id).toLowerCase();
      const bucket = typeBuckets.get(key) || { _id: key, count: 0, rental: 0, variants: [] };
      bucket.count += group.count;
      bucket.rental += Number(group.rental) || 0;
      bucket.variants.push(...(group.variants || []));
      typeBuckets.set(key, bucket);
    });
    [...typeBuckets.values()].sort((a, b) => b.count - a.count).forEach((group) => {
      if (BLANK_TYPES.has(group._id)) {
        unspecifiedCount += group.count;
        unspecifiedRental += Number(group.rental) || 0;
        return;
      }
      const variants = [...new Set(group.variants.filter(Boolean))].sort();
      assetsByDeviceType.push({ _id: typeLabel(group._id, variants), variants, ...splitOf(group.count, group.rental) });
    });
    if (unspecifiedCount) assetsByDeviceType.push({ _id: 'Unspecified', variants: [], ...splitOf(unspecifiedCount, unspecifiedRental) });

    // Every status from the schema in a fixed order, so bars and colours never shift
    const statusCounts = new Map(statusGroups.map((group) => [group._id || 'Unspecified', group]));
    const assetsByStatus = Asset.schema.path('status').enumValues.map((status) => {
      const group = statusCounts.get(status);
      return { _id: status, ...splitOf(group ? group.count : 0, group ? group.rental : 0) };
    });
    statusCounts.forEach((group, status) => {
      if (!assetsByStatus.some((s) => s._id === status)) assetsByStatus.push({ _id: status, ...splitOf(group.count, group.rental) });
    });

    // Rental counts for the status KPI cards. vpel is always derived as (headline - rental),
    // so the two halves on a card can never disagree with the number printed above them.
    const rentalForStatus = (status) => {
      const group = statusGroups.find((g) => g._id === status);
      return Math.max(Number(group && group.rental) || 0, 0);
    };
    const inUseRental = Math.min(rentalForStatus('In Use'), inUse);
    const inStockRental = Math.min(rentalForStatus('In Stock'), inStock);

    const trendData = {
      labels: months.map((m) => m.label),
      added: addedCounts,
      totals: { added: addedCounts.reduce((total, v) => total + v, 0) }
    };

    res.json({
      kpis: {
        totalAssets,
        inUse,
        inStock,
        inUseRental,
        inUseVpel: inUse - inUseRental,
        inStockRental,
        inStockVpel: inStock - inStockRental,
        rentalChargesTotal: rentalCharges.sum,
        rentalChargesPriced: rentalCharges.priced
      },
      ownershipCounts,
      charts: {
        assetsByDeviceType,
        assetsByStatus,
        trendData
      },
      recentActivities,
      generatedAt: new Date()
    });
  } catch (err) {
    sendError(res, err, 'assets/dashboard-stats');
  }
});

// GET single asset
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid asset id.' });
    const asset = await Asset.findById(req.params.id).lean();
    if (!asset) return res.status(404).json({ message: 'Asset not found' });
    res.json(asset);
  } catch (err) {
    sendError(res, err, 'assets/get');
  }
});

// POST new asset
router.post('/', checkPermission('assets.html'), async (req, res) => {
  try {
    const data = assetBody(req.body);
    checkOwnershipType(data);
    const newAsset = await Asset.create(data);
    logActivity(req, 'asset.create', newAsset.assetTagNumber,
      [newAsset.deviceType, newAsset.make, newAsset.ownership, newAsset.status,
        newAsset.rentalCharges != null ? `Rental ₹${newAsset.rentalCharges}` : ''].filter(Boolean).join(' · '));
    res.status(201).json(newAsset);
  } catch (err) {
    sendAssetError(res, err, 'assets/create');
  }
});

// PUT update asset
router.put('/:id', checkPermission('edit_asset'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid asset id.' });
    const data = assetBody(req.body);
    // Software and networking devices stay VPEL: check the pair as it will be after this edit
    if (Object.prototype.hasOwnProperty.call(data, 'deviceType') || Object.prototype.hasOwnProperty.call(data, 'ownership')) {
      const current = await Asset.findById(req.params.id).select('deviceType ownership').lean();
      if (!current) return res.status(404).json({ message: 'Asset not found' });
      checkOwnershipType(data, current);
    }
    // A charge sent on its own (the Rental pop-up's price box) may only land on a Rental asset
    const chargeOnly = data.rentalCharges != null && !Object.prototype.hasOwnProperty.call(data, 'ownership');
    const before = await Asset.findOneAndUpdate(
      chargeOnly ? { _id: req.params.id, ownership: 'Rental' } : { _id: req.params.id },
      { $set: data },
      { new: false, runValidators: true }
    ).lean();
    const updatedAsset = before ? await Asset.findById(req.params.id) : null;
    if (!updatedAsset) {
      if (chargeOnly && await Asset.exists({ _id: req.params.id })) {
        return res.status(400).json({ message: 'Rental Charges can only be set on a Rental asset. Change its Ownership to Rental first.' });
      }
      return res.status(404).json({ message: 'Asset not found' });
    }
    const changes = assetChanges(before, updatedAsset.toObject());
    if (changes) logActivity(req, 'asset.update', updatedAsset.assetTagNumber, changes);
    // A manager / user (not a Super Admin) changed the Remark -> message in the admin's Notifications
    if (Object.prototype.hasOwnProperty.call(data, 'remark')) {
      await notifyRemarkChange(req, updatedAsset, before.remark, updatedAsset.remark);
    }
    res.json(updatedAsset);
  } catch (err) {
    sendAssetError(res, err, 'assets/update');
  }
});

// PATCH only the Remark (Reports -> Remark cell). "Edit Report" access is enough; Edit Asset too.
// A change by anyone who is not a Super Admin goes to the admin's Notifications.
router.patch('/:id/remark', checkPermission('edit_asset', 'edit_report'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid asset id.' });
    if (typeof req.body.remark !== 'string') return res.status(400).json({ message: 'Remark must be text.' });
    const remark = req.body.remark.trim().slice(0, 500);
    const before = await Asset.findByIdAndUpdate(req.params.id, { $set: { remark } }, { new: false }).lean();
    if (!before) return res.status(404).json({ message: 'Asset not found' });
    const oldRemark = (before.remark || '').trim();
    if (oldRemark !== remark) {
      logActivity(req, 'asset.update', before.assetTagNumber, `Remark: ${oldRemark || '-'} → ${remark || '-'}`);
      await notifyRemarkChange(req, { ...before, remark }, oldRemark, remark);
    }
    res.json({ _id: before._id, assetTagNumber: before.assetTagNumber, remark });
  } catch (err) {
    sendError(res, err, 'assets/remark');
  }
});

// DELETE asset
router.delete('/:id', checkPermission('delete_asset'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid asset id.' });
    const asset = await Asset.findByIdAndDelete(req.params.id);
    if (!asset) return res.status(404).json({ message: 'Asset not found' });
    logActivity(req, 'asset.delete', asset.assetTagNumber,
      [asset.deviceType, asset.make, asset.ownership, asset.assignedToName ? `was with ${asset.assignedToName}` : ''].filter(Boolean).join(' · '));
    res.json({ message: 'Asset deleted' });
  } catch (err) {
    sendError(res, err, 'assets/delete');
  }
});

module.exports = router;
