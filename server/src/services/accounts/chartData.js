// The starting chart of accounts. Each has a `key`, so the app can find it whatever the
// admin later renames it to. Accounts are never deleted, only made inactive.
export const DEFAULT_CHART = [
  { key: 'bank_main', code: '1000', name: 'Main bank account', type: 'ASSET', isBank: true },
  { key: 'cash', code: '1010', name: 'Petty cash', type: 'ASSET', isBank: true },
  { key: 'paystack', code: '1020', name: 'Paystack balance', type: 'ASSET', isBank: true, description: 'Online payments received but not yet paid out to the bank' },
  { key: 'members', code: '1100', name: "Members' accounts", type: 'ASSET', description: 'What members owe, less advance payments they have made' },
  { key: 'fixed_assets', code: '1500', name: 'Equipment and fixed assets', type: 'ASSET' },
  { key: 'suppliers', code: '2000', name: 'Suppliers owed', type: 'LIABILITY' },
  { key: 'deposits', code: '2100', name: 'Amenity deposits held', type: 'LIABILITY', description: 'Booking deposits to be refunded or forfeited' },
  { key: 'accruals', code: '2200', name: 'Accruals', type: 'LIABILITY' },
  { key: 'fund', code: '3000', name: 'Accumulated fund', type: 'EQUITY', description: "The association's surplus built up over the years" },
  { key: 'income_DUES', code: '4000', name: 'Estate dues', type: 'INCOME' },
  { key: 'income_SECURITY', code: '4010', name: 'Security levy', type: 'INCOME' },
  { key: 'income_WASTE', code: '4020', name: 'Waste levy', type: 'INCOME' },
  { key: 'income_WATER', code: '4030', name: 'Water charges', type: 'INCOME' },
  { key: 'income_POWER', code: '4040', name: 'Power charges', type: 'INCOME' },
  { key: 'income_AMENITY', code: '4050', name: 'Amenity fees', type: 'INCOME' },
  { key: 'income_OTHER', code: '4090', name: 'Other charges', type: 'INCOME' },
  { key: 'forfeits', code: '4100', name: 'Forfeited deposits', type: 'INCOME' },
  { key: 'other_income', code: '4200', name: 'Interest and other income', type: 'INCOME' },
  // Expense accounts: the names match the old fixed expense categories, so old expenses map across.
  { key: 'exp_security', code: '5000', name: 'Security', type: 'EXPENSE' },
  { key: 'exp_power', code: '5010', name: 'Electricity / Diesel', type: 'EXPENSE' },
  { key: 'exp_water', code: '5020', name: 'Water', type: 'EXPENSE' },
  { key: 'exp_waste', code: '5030', name: 'Waste Disposal', type: 'EXPENSE' },
  { key: 'exp_repairs', code: '5040', name: 'Repairs & Maintenance', type: 'EXPENSE' },
  { key: 'exp_roads', code: '5050', name: 'Roads & Drainage', type: 'EXPENSE' },
  { key: 'exp_salaries', code: '5060', name: 'Salaries & Wages', type: 'EXPENSE' },
  { key: 'exp_admin', code: '5070', name: 'Administration', type: 'EXPENSE' },
  { key: 'bank_charges', code: '5080', name: 'Bank Charges', type: 'EXPENSE' },
  { key: 'exp_events', code: '5090', name: 'Events', type: 'EXPENSE' },
  { key: 'exp_other', code: '5190', name: 'Other', type: 'EXPENSE' },
  { key: 'concessions', code: '5200', name: 'Concessions and write-offs', type: 'EXPENSE', description: 'Credit given to members (goodwill, waivers)' },
];


// Which account a payment goes into, by how it was paid.
export const METHOD_ACCOUNT = { CASH: 'cash', BANK_TRANSFER: 'bank_main', POS: 'bank_main', PAYSTACK: 'paystack' };
