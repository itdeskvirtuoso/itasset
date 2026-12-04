// Server-side twin of the filters the screens used to run in the browser.
//
// Reports, Warranty and the dashboard KPI pop-up used to download EVERY asset and filter
// them in the browser. That is fine for a few thousand rows and unusable at 1 lakh
// (65 MB per page load, a frozen tab). These helpers turn the same filters into one
// MongoDB query, so the server sends back only the page the user is looking at.
//
// Every rule here reproduces the old browser logic exactly - test/assetQuery.test.js
// checks the two against each other on 1 lakh generated records.

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Fields a plain search word looks in (same list the Reports screen used)
const SEARCH_FIELDS = ['assetTagNumber', 'serialNumber', 'deviceType', 'make', 'model', 'softwareCategory',
  'status', 'assignedToName', 'employeeId', 'remark', 'vendorName', 'macAddress', 'processor', 'os'];

// "key:value" search prefixes -> asset fields
const SEARCH_KEYS = {
  tag: ['assetTagNumber'], serial: ['serialNumber'], sn: ['serialNumber'],
  type: ['deviceType'], device: ['deviceType'], make: ['make'], model: ['model'],
  status: ['status'], user: ['assignedToName'], name: ['assignedToName'],
  emp: ['employeeId'], id: ['employeeId'], remark: ['remark'], manager: ['vendorName'], vendor: ['vendorName']
};

// Characters the search ignores, so "latitude 5400" finds "Latitude-5400"
const SEPARATOR_CLASS = '[\\s\\-_./\\\\:,]';
const SEPARATORS_RE = /[\s\-_./\\:,]+/g;
const MAX_SEARCH_LENGTH = 200;
const MAX_SEARCH_TERMS = 10;

function compact(value) {
  return String(value == null ? '' : value).toLowerCase().replace(SEPARATORS_RE, '');
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "tag:VP-001 rahul" -> [{ fields: ['assetTagNumber'], value: 'vp001' }, { fields: SEARCH_FIELDS, value: 'rahul' }]
function parseSearch(text) {
  const terms = [];
  String(text || '').slice(0, MAX_SEARCH_LENGTH).trim().split(/\s+/).filter(Boolean).forEach((part) => {
    const m = part.match(/^([a-z]+):(.*)$/i);
    if (m && SEARCH_KEYS[m[1].toLowerCase()]) {
      if (m[2]) terms.push({ fields: SEARCH_KEYS[m[1].toLowerCase()], value: compact(m[2]) });
    } else {
      terms.push({ fields: SEARCH_FIELDS, value: compact(part) });
    }
  });
  return terms.filter((t) => t.value).slice(0, MAX_SEARCH_TERMS);
}

// The browser compared compact(field).includes(value). The same match, done by MongoDB on the
// stored text: the letters of the value in order, with any separators allowed between them.
// Array.from keeps emoji and other multi-unit characters whole.
function termRegex(value) {
  return new RegExp(Array.from(value).map(escapeRegex).join(SEPARATOR_CLASS + '*'), 'i');
}

// Every term must match some field (AND across terms, OR across fields)
function searchClauses(text) {
  return parseSearch(text).map((term) => {
    const re = termRegex(term.value);
    return { $or: term.fields.map((field) => ({ [field]: re })) };
  });
}

// ---------------------------------------------------------------------------
// Ownership, device type, KPI card
// ---------------------------------------------------------------------------

// "Rental" matches rented assets; "VPEL" matches everything else - including legacy rows
// saved as 'Owned', 'VIRTUOSO' or blank - so the VPEL and Rental counts always sum to the total.
function ownershipFilter(value) {
  const scope = String(value || '').trim();
  if (!scope || scope === 'All') return {};
  if (/rent/i.test(scope)) return { ownership: 'Rental' };
  return { ownership: { $ne: 'Rental' } };
}

// Device type as the screens show it: trimmed and case-insensitive ("Laptop" = " LAPTOP ")
function deviceTypeClause(names) {
  const list = [].concat(names).map((n) => String(n || '').trim().toLowerCase()).filter(Boolean);
  if (!list.length) return null;
  return { deviceType: new RegExp('^\\s*(?:' + list.map(escapeRegex).join('|') + ')\\s*$', 'i') };
}

// ---------------------------------------------------------------------------
// Device types: one name per type
// ---------------------------------------------------------------------------

// The types the Add Asset form offers, each with the other spellings that mean the same thing
// (old imports, sheet names, hand-typed Edit values). Saving always stores the first name,
// and every filter / count treats all the spellings of a type as that one type.
const DEVICE_TYPES = {
  'Laptop': ['laptop', 'laptops'],
  'Desktop': ['desktop', 'desktops', 'desktop pc', 'desktop computer', 'desktop computers'],
  'Server': ['server', 'servers'],
  'Printer': ['printer', 'printers'],
  'Monitor': ['monitor', 'monitors'],
  'Software': ['software', 'softwares'],
  'Networking Device': ['networking device', 'networking devices', 'network device', 'network devices',
    'networking', 'network', 'networking equipment', 'network equipment']
};
// Types that only VPEL owns: a Rental asset can never be one of these.
// Software licences are VPEL's own (never rented), same as networking devices.
const VPEL_ONLY_TYPES = ['Software', 'Networking Device'];

const ALIAS_TO_TYPE = new Map();
Object.keys(DEVICE_TYPES).forEach((type) => DEVICE_TYPES[type].forEach((alias) => ALIAS_TO_TYPE.set(alias, type)));

// " desktops " -> "Desktop", "Network Devices" -> "Networking Device", "UPS" -> "UPS" (unknown types kept as typed)
const normalizeTypeKey = (value) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ').toLowerCase();
function canonicalDeviceType(value) {
  const text = String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
  return ALIAS_TO_TYPE.get(text.toLowerCase()) || text;
}

// Every spelling of the type a name belongs to ("monitors" -> ['monitor', 'monitors'])
function deviceTypeAliases(value) {
  const key = normalizeTypeKey(value);
  if (!key) return [];
  const type = ALIAS_TO_TYPE.get(key);
  return type ? DEVICE_TYPES[type].slice() : [key];
}

const isRentalOwnership = (value) => /rent/i.test(String(value || ''));
const isVpelOnlyType = (value) => VPEL_ONLY_TYPES.includes(canonicalDeviceType(value));

// The one ownership rule on device types: software and networking devices are VPEL's, never Rental.
// Returns the message to show, or null when the pair is fine.
function ownershipTypeError(deviceType, ownership) {
  if (isRentalOwnership(ownership) && isVpelOnlyType(deviceType)) {
    return `${canonicalDeviceType(deviceType)} cannot be a Rental asset - ${canonicalDeviceType(deviceType)} is VPEL only.`;
  }
  return null;
}

// The dashboard KPI cards
const KPI_CATEGORIES = {
  'Total': () => null,
  'In Use': () => ({ status: 'In Use' }),
  'In Stock': () => ({ status: 'In Stock' }),
  'Desktops': () => deviceTypeClause(DEVICE_TYPES['Desktop']),
  'Software': () => deviceTypeClause(DEVICE_TYPES['Software']),
  'Monitors': () => deviceTypeClause(DEVICE_TYPES['Monitor']),
  'Printers': () => deviceTypeClause(DEVICE_TYPES['Printer']),
  'Networking': () => deviceTypeClause(DEVICE_TYPES['Networking Device'])
};

function categoryClause(category) {
  const build = KPI_CATEGORIES[String(category || '')];
  return build ? build() : null;
}

// ---------------------------------------------------------------------------
// Warranty
// ---------------------------------------------------------------------------

const WARRANTY_SOON_MS = 30 * 24 * 60 * 60 * 1000;
const WARRANTY_KINDS = ['expired', 'expiring', 'valid', 'no-date'];

// expired: before now - expiring: within 30 days - valid: later - no-date: none recorded
function warrantyClause(kind, now = new Date()) {
  const soon = new Date(now.getTime() + WARRANTY_SOON_MS);
  switch (kind) {
    case 'expired': return { warrantyEndDate: { $lt: now } };
    case 'expiring': return { warrantyEndDate: { $gte: now, $lte: soon } };
    case 'valid': return { warrantyEndDate: { $gt: soon } };
    case 'no-date': return { warrantyEndDate: null }; // null or missing
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// Day / Month / Year filter
// ---------------------------------------------------------------------------

// The date a row is filed under: its Assign Date, or when the record was created.
// Dates before 1990 are Excel-import junk (e.g. 1905) and count as missing - same rule as
// the screens. Calendar parts are read in the user's own time zone, like the browser did.
const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

// Old names some browsers still report, mapped to the names every MongoDB version knows
const TIME_ZONE_ALIASES = {
  'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Rangoon': 'Asia/Yangon', 'Asia/Dacca': 'Asia/Dhaka', 'Asia/Thimbu': 'Asia/Thimphu'
};

function resolveTimeZone(tz) {
  const raw = String(tz || '').trim();
  const name = TIME_ZONE_ALIASES[raw] || raw;
  if (!name || name.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(name)) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch (e) {
    return DEFAULT_TIME_ZONE;
  }
}

function intIn(value, min, max) {
  const text = String(value == null ? '' : value).trim();
  if (!/^\d{1,4}$/.test(text)) return null;
  const n = parseInt(text, 10);
  return n >= min && n <= max ? n : null;
}

function validDateExpr(field, timezone) {
  return {
    $and: [
      { $eq: [{ $type: field }, 'date'] },
      { $gte: [{ $year: { date: field, timezone } }, 1990] }
    ]
  };
}

// day 1-31, month 0-11 (as the dropdowns send it), year e.g. 2026
function dateClause({ day, month, year } = {}, tz) {
  const d = intIn(day, 1, 31);
  const m = intIn(month, 0, 11);
  const y = intIn(year, 1000, 9999);
  if (d === null && m === null && y === null) return null;
  const timezone = resolveTimeZone(tz);

  const checks = [{ $ne: ['$$d', null] }];
  if (y !== null) checks.push({ $eq: [{ $year: { date: '$$d', timezone } }, y] });
  if (m !== null) checks.push({ $eq: [{ $month: { date: '$$d', timezone } }, m + 1] }); // Mongo months are 1-12
  if (d !== null) checks.push({ $eq: [{ $dayOfMonth: { date: '$$d', timezone } }, d] });

  return {
    $expr: {
      $let: {
        vars: {
          d: {
            $cond: [validDateExpr('$purchaseDate', timezone), '$purchaseDate',
              { $cond: [validDateExpr('$createdAt', timezone), '$createdAt', null] }]
          }
        },
        in: { $and: checks }
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Whole filter + paging
// ---------------------------------------------------------------------------

const str = (value) => (typeof value === 'string' ? value.trim() : (typeof value === 'number' ? String(value) : ''));

// Builds one MongoDB filter from the query string of any list screen.
//   ownership, category (KPI card), status, device (lower-case type), deviceType (exact, legacy),
//   warranty (expired|expiring|valid|no-date), day, month, year, tz, q (search text), rent (Rental Charge)
function buildAssetFilter(query = {}, now = new Date()) {
  const parts = [];
  const ownership = ownershipFilter(str(query.ownership));
  if (Object.keys(ownership).length) parts.push(ownership);

  const category = categoryClause(str(query.category));
  if (category) parts.push(category);

  const status = str(query.status);
  if (status) parts.push({ status });

  const legacyType = str(query.deviceType);
  if (legacyType) parts.push({ deviceType: legacyType });

  // device=monitor also finds rows saved as "Monitors": every spelling of the type
  const device = deviceTypeClause(deviceTypeAliases(str(query.device)));
  if (device) parts.push(device);

  // rent=1500: only assets whose Rental Charge is exactly that price (the Rental pop-up shortlist)
  const rent = str(query.rent) ? parseRentalCharges(str(query.rent)) : null;
  if (typeof rent === 'number') parts.push({ rentalCharges: rent });

  const warranty = WARRANTY_KINDS.includes(str(query.warranty)) ? warrantyClause(str(query.warranty), now) : null;
  if (warranty) parts.push(warranty);

  const dates = dateClause({ day: str(query.day), month: str(query.month), year: str(query.year) }, str(query.tz));
  if (dates) parts.push(dates);

  parts.push(...searchClauses(str(query.q)));

  if (!parts.length) return {};
  if (parts.length === 1) return parts[0];
  return { $and: parts };
}

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

function pageParams(query = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { page, limit, skip: (page - 1) * limit };
}

// Newest first; _id breaks ties so paging never repeats or skips a row
const LIST_SORT = { createdAt: -1, _id: -1 };

// ---------------------------------------------------------------------------
// Rental Charges
// ---------------------------------------------------------------------------

// Amount typed by a user or found in an Excel cell -> number of rupees.
//   1500 -> 1500 | "₹ 1,500/-" -> 1500 | "Rs. 2,450.50 per month" -> 2450.5 | "INR 900" -> 900
//   "" / null / "NA" / "-" -> null (not set)
//   anything else with no number in it (e.g. "free", "abc") -> undefined (invalid)
//   negative amounts -> undefined (invalid)
const MAX_RENTAL_CHARGES = 1e12;
function parseRentalCharges(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > MAX_RENTAL_CHARGES) return undefined;
    return Math.round(value * 100) / 100;
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || /^(na|n\/a|nil|none|-+)$/i.test(text)) return null;
  if (/(^|[^\d])-\s*\d/.test(text)) return undefined; // "-500" / "Rs -500" is not a rent ("1500/-" is fine)
  // First amount in the text. "Rs.1500" is 1500 (the dot after Rs is not a decimal point); ".5" is 0.5.
  const match = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)|(?:^|\s)(\.\d+)/);
  if (!match) return undefined;
  const n = Number(match[1] || match[2]);
  if (!Number.isFinite(n) || n > MAX_RENTAL_CHARGES) return undefined;
  return Math.round(n * 100) / 100;
}

// List sort. Default: newest first. ?sort=rentalCharges (low -> high) or ?sort=-rentalCharges
// (high -> low); assets with no charge entered always go last, so a shortlist starts with real prices.
const RENTAL_SORTS = { rentalCharges: 1, '-rentalCharges': -1 };
function rentalSortDirection(query = {}) {
  const key = str(query.sort);
  return Object.prototype.hasOwnProperty.call(RENTAL_SORTS, key) ? RENTAL_SORTS[key] : 0;
}

// "laptop" -> "Laptop" (how the device dropdowns have always labelled a type);
// a known spelling gets its type's own name ("networking devices" -> "Networking Device")
function deviceTypeLabel(key) {
  const type = ALIAS_TO_TYPE.get(normalizeTypeKey(key));
  if (type) return type;
  return key.charAt(0).toUpperCase() + key.slice(1);
}

module.exports = {
  SEARCH_FIELDS,
  SEARCH_KEYS,
  KPI_CATEGORIES,
  DEVICE_TYPES,
  VPEL_ONLY_TYPES,
  WARRANTY_KINDS,
  LIST_SORT,
  DEFAULT_TIME_ZONE,
  MAX_PAGE_SIZE,
  compact,
  parseSearch,
  searchClauses,
  ownershipFilter,
  deviceTypeClause,
  categoryClause,
  warrantyClause,
  dateClause,
  resolveTimeZone,
  buildAssetFilter,
  pageParams,
  deviceTypeLabel,
  canonicalDeviceType,
  deviceTypeAliases,
  isVpelOnlyType,
  isRentalOwnership,
  ownershipTypeError,
  escapeRegex,
  parseRentalCharges,
  rentalSortDirection
};
