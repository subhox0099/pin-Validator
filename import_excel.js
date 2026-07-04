const fs = require('fs');
const path = require('path');
const { initDatabase, savePincodeWithPostOffices } = require('./database');

// We will attempt to dynamically require 'xlsx'. If it is not installed, we instruct how to run the script.
let XLSX;
try {
  XLSX = require('xlsx');
} catch (err) {
  console.error('\nError: The "xlsx" package is required to run this import script.');
  console.log('Please run the following command first to install it:');
  console.log('   npm install xlsx\n');
  process.exit(1);
}

// Configurable constants
const EXCEL_FILE_NAME = 'pincodes.xlsx';
const EXCEL_FILE_PATH = path.join(__dirname, EXCEL_FILE_NAME);

async function importExcelData() {
  if (!fs.existsSync(EXCEL_FILE_PATH)) {
    console.error(`\nError: Excel sheet not found at path: ${EXCEL_FILE_PATH}`);
    console.log(`Please place your Excel file in the project folder and rename it to: "${EXCEL_FILE_NAME}"\n`);
    return;
  }

  console.log(`\n==================================================`);
  console.log(` Reading ${EXCEL_FILE_NAME}...`);
  console.log(`==================================================`);

  // 1. Read Workbook
  const workbook = XLSX.readFile(EXCEL_FILE_PATH);
  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  
  // 2. Convert sheet to JSON array
  console.log(`Converting sheet "${sheetName}" to JSON data...`);
  const rows = XLSX.utils.sheet_to_json(worksheet);
  
  if (rows.length === 0) {
    console.error('Error: Excel sheet is empty!');
    return;
  }

  console.log(`Found ${rows.length} rows in the spreadsheet.`);
  console.log('Inspecting column headers:');
  console.log(Object.keys(rows[0]));

  // 3. Normalize column headers
  // We look for common header variations (case-insensitive)
  const getHeaderKey = (row, possibilities) => {
    const keys = Object.keys(row);
    for (const pos of possibilities) {
      const match = keys.find(k => k.toLowerCase().replace(/[\s_-]/g, '') === pos.toLowerCase());
      if (match) return match;
    }
    return null;
  };

  // Find the correct headers
  const firstRow = rows[0];
  const pincodeKey = getHeaderKey(firstRow, ['pincode', 'pincodes', 'pin', 'pincodecode']);
  const stateKey = getHeaderKey(firstRow, ['state', 'statename', 'states']);
  const districtKey = getHeaderKey(firstRow, ['district', 'districtname', 'districts']);
  const officeNameKey = getHeaderKey(firstRow, ['officename', 'postoffice', 'poname', 'office', 'postofficename']);
  const deliveryStatusKey = getHeaderKey(firstRow, ['deliverystatus', 'delivery', 'status']);
  const cityKey = getHeaderKey(firstRow, ['taluk', 'block', 'city', 'tehsil', 'division']);

  if (!pincodeKey || !stateKey || !districtKey || !officeNameKey) {
    console.error('\nError: Required column headers not found in the spreadsheet.');
    console.log('Make sure your Excel sheet contains columns similar to:');
    console.log(' - Pincode / PIN (pincode digits)');
    console.log(' - State / State Name');
    console.log(' - District / District Name');
    console.log(' - Office Name / Post Office Name');
    console.log('Expected headers identified in your file:');
    console.log(` - PIN code: ${pincodeKey || 'NOT FOUND'}`);
    console.log(` - State: ${stateKey || 'NOT FOUND'}`);
    console.log(` - District: ${districtKey || 'NOT FOUND'}`);
    console.log(` - Post Office: ${officeNameKey || 'NOT FOUND'}\n`);
    return;
  }

  console.log('\nHeaders detected successfully:');
  console.log(` - PIN Code field: "${pincodeKey}"`);
  console.log(` - State field: "${stateKey}"`);
  console.log(` - District field: "${districtKey}"`);
  console.log(` - Post Office field: "${officeNameKey}"`);
  console.log(` - City/Block field: "${cityKey || 'Defaulting to District'}"`);
  console.log(` - Delivery status field: "${deliveryStatusKey || 'None'}"\n`);

  // 4. Group rows by PIN code
  console.log('Grouping rows by PIN code...');
  const pincodeGroups = {};

  for (const row of rows) {
    let pin = String(row[pincodeKey]).trim();
    
    // Validate format (6 digits, non-zero start)
    if (!/^[1-9]\d{5}$/.test(pin)) {
      continue; // Skip invalid formats in sheet
    }

    const state = String(row[stateKey] || '').trim();
    const district = String(row[districtKey] || '').trim();
    const city = cityKey ? String(row[cityKey] || '').trim() : district;
    const poName = String(row[officeNameKey] || '').trim();
    const deliveryStatus = deliveryStatusKey ? String(row[deliveryStatusKey] || '').trim() : 'Delivery';

    if (!pincodeGroups[pin]) {
      pincodeGroups[pin] = {
        pincode: pin,
        state,
        district,
        city,
        postOffices: []
      };
    }

    pincodeGroups[pin].postOffices.push({
      name: poName,
      delivery_status: deliveryStatus
    });
  }

  const uniquePincodesCount = Object.keys(pincodeGroups).length;
  console.log(`Grouped data into ${uniquePincodesCount} unique valid PIN codes.`);

  // 5. Open database connection
  console.log('Connecting to database...');
  const db = await initDatabase();

  // 6. Write to database using transaction chunks
  console.log('Writing records to database in bulk transaction...');
  
  const pinsToImport = Object.values(pincodeGroups);
  let importedCount = 0;
  
  // Wrap database operations in a single fast transaction
  await db.run('BEGIN TRANSACTION;');
  
  try {
    for (const pinData of pinsToImport) {
      // 1. Insert pincode
      await db.run(
        `INSERT OR REPLACE INTO pincodes (pincode, state, district, city, source) 
         VALUES (?, ?, ?, ?, 'excel_import');`,
        [pinData.pincode, pinData.state, pinData.district, pinData.city]
      );

      // 2. Delete existing POs for this PIN
      await db.run('DELETE FROM post_offices WHERE pincode = ?;', pinData.pincode);

      // 3. Insert new POs
      const stmt = await db.prepare('INSERT INTO post_offices (pincode, name, delivery_status) VALUES (?, ?, ?);');
      for (const po of pinData.postOffices) {
        await stmt.run([pinData.pincode, po.name, po.delivery_status]);
      }
      await stmt.finalize();

      importedCount++;
      
      if (importedCount % 1000 === 0) {
        console.log(`Processed ${importedCount} / ${uniquePincodesCount} PIN codes...`);
      }
    }

    await db.run('COMMIT;');
    console.log(`\n==================================================`);
    console.log(` SUCCESS: Imported ${importedCount} PIN codes with their post offices.`);
    console.log(`==================================================\n`);
  } catch (dbErr) {
    await db.run('ROLLBACK;');
    console.error('Error during database import transaction, database rolled back:', dbErr);
  }
}

// Execute import
importExcelData().catch(console.error);
