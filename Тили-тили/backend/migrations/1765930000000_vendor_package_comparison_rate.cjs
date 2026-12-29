exports.up = pgm => pgm.addColumn('vendor_packages', { comparison_rate: { type: 'jsonb' } })
exports.down = pgm => pgm.dropColumn('vendor_packages', 'comparison_rate')
