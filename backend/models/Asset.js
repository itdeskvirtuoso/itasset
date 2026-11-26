const mongoose = require('mongoose');

const AssetSchema = new mongoose.Schema({
    assetTagNumber: { type: String, required: true, unique: true },
    serialNumber: { type: String },
    deviceType: { type: String }, // Laptop, Desktop, Server, Monitor, etc.
    make: { type: String },
    softwareCategory: { type: String },
    model: { type: String },
    processor: { type: String },
    generation: { type: String },
    ram: { type: String },
    storage: { type: String },
    os: { type: String },
    macAddress: { type: String },
    // Only two buckets, so VPEL + Rental always adds up to the total asset count.
    // Legacy rows ('Owned', 'VIRTUOSO', blank) are read as VPEL by ownershipFilter() in routes/assets.js.
    ownership: { type: String, enum: ['VPEL', 'Rental'], default: 'VPEL' },
    vendorName: { type: String }, // Shown everywhere as "Manager Name" (was Vendor Name)
    // Rent for a Rental asset, typed in by hand (Add Asset on the Rental tab, the Rental card
    // pop-ups, Edit, or the "Rental Charges" Excel column). Plain amount in rupees; empty = not set.
    // VPEL assets never carry one (routes/assets.js clears it when ownership is VPEL).
    rentalCharges: { type: Number, min: [0, 'Rental Charges cannot be negative.'], default: null },
    purchaseDate: { type: Date },
    warrantyEndDate: { type: Date },
    status: { 
        type: String, 
        enum: ['In Stock', 'In Use', 'Under Repair', 'Lost', 'Damaged', 'Returned', 'Scrapped'],
        default: 'In Stock'
    },
    assignedToName: { type: String, default: '' },
    employeeId: { type: String, default: '' },
    assignedBy: { type: String, default: '' },
    remark: { type: String }
}, { timestamps: true });

// Add performance indexes
AssetSchema.index({ status: 1 });
AssetSchema.index({ deviceType: 1 });
AssetSchema.index({ ownership: 1 });
AssetSchema.index({ assignedToName: 1 });
AssetSchema.index({ employeeId: 1 });
AssetSchema.index({ serialNumber: 1 });
// List screens: newest first, paged (_id keeps the order stable between pages)
AssetSchema.index({ createdAt: -1, _id: -1 });
// Dashboard "recent activity"
AssetSchema.index({ updatedAt: -1 });
// Warranty tracker: expired / expiring / active counts and filters
AssetSchema.index({ warrantyEndDate: 1 });
// Dashboard + KPI cards: status counts inside an ownership scope
AssetSchema.index({ ownership: 1, status: 1 });
// Rental card pop-ups: sort by Rental Charges (low-high / high-low) inside the Rental scope
AssetSchema.index({ ownership: 1, rentalCharges: 1 });

module.exports = mongoose.model('Asset', AssetSchema);
