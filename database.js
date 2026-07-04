const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const path = require('path');

const DB_PATH = path.join(__dirname, 'pincodes.db');
let db = null;

// Initialize Database
async function initDatabase() {
  if (db) return db;

  db = await open({
    filename: DB_PATH,
    driver: sqlite3.Database
  });

  // Enable foreign keys
  await db.run('PRAGMA foreign_keys = ON;');

  // Create Pincodes table
  await db.exec(`
    CREATE TABLE IF NOT EXISTS pincodes (
      pincode TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      district TEXT NOT NULL,
      city TEXT NOT NULL,
      source TEXT DEFAULT 'api',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Explicitly create an index on the pincode column to guarantee O(1)/O(log N) lookup speed
  await db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pincodes_pincode ON pincodes(pincode);
  `);

  // Create Post Offices table (one pincode has many post offices)
  await db.exec(`
    CREATE TABLE IF NOT EXISTS post_offices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pincode TEXT NOT NULL,
      name TEXT NOT NULL,
      delivery_status TEXT,
      FOREIGN KEY (pincode) REFERENCES pincodes(pincode) ON DELETE CASCADE
    );
  `);

  // Create index on post_offices(pincode) for faster joins
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_post_offices_pincode ON post_offices(pincode);
  `);

  // Seed default data if empty
  await seedDatabaseIfEmpty();

  return db;
}

// Get Database Connection
async function getDB() {
  if (!db) {
    await initDatabase();
  }
  return db;
}

// Seed function to pre-populate common Indian PIN codes
async function seedDatabaseIfEmpty() {
  const rowCount = await db.get('SELECT COUNT(*) as count FROM pincodes;');
  if (rowCount.count > 0) {
    console.log('Database already initialized. Skipping seeding.');
    return;
  }

  console.log('Seeding initial Indian PIN Code dataset...');

  const seeds = [
    {
      pincode: '110001',
      state: 'Delhi',
      district: 'New Delhi',
      city: 'New Delhi G.P.O.',
      postOffices: [
        { name: 'New Delhi G.P.O.', delivery_status: 'Delivery' },
        { name: 'Parliament House S.O', delivery_status: 'Non-Delivery' },
        { name: 'Connaught Place S.O', delivery_status: 'Non-Delivery' }
      ]
    },
    {
      pincode: '400001',
      state: 'Maharashtra',
      district: 'Mumbai',
      city: 'Mumbai G.P.O.',
      postOffices: [
        { name: 'Mumbai G.P.O.', delivery_status: 'Delivery' },
        { name: 'Bazargate S.O', delivery_status: 'Non-Delivery' },
        { name: 'Taj Mahal S.O', delivery_status: 'Non-Delivery' }
      ]
    },
    {
      pincode: '560001',
      state: 'Karnataka',
      district: 'Bengaluru',
      city: 'Bengaluru G.P.O.',
      postOffices: [
        { name: 'Bengaluru G.P.O.', delivery_status: 'Delivery' },
        { name: 'Raj Bhawan S.O', delivery_status: 'Non-Delivery' },
        { name: 'Vidhana Soudha S.O', delivery_status: 'Delivery' }
      ]
    },
    {
      pincode: '600001',
      state: 'Tamil Nadu',
      district: 'Chennai',
      city: 'Chennai G.P.O.',
      postOffices: [
        { name: 'Chennai G.P.O.', delivery_status: 'Delivery' },
        { name: 'Mannady S.O', delivery_status: 'Non-Delivery' }
      ]
    },
    {
      pincode: '700001',
      state: 'West Bengal',
      district: 'Kolkata',
      city: 'Kolkata G.P.O.',
      postOffices: [
        { name: 'Kolkata G.P.O.', delivery_status: 'Delivery' },
        { name: 'Radhabazar S.O', delivery_status: 'Non-Delivery' }
      ]
    },
    {
      pincode: '500001',
      state: 'Telangana',
      district: 'Hyderabad',
      city: 'Hyderabad G.P.O.',
      postOffices: [
        { name: 'Hyderabad G.P.O.', delivery_status: 'Delivery' },
        { name: 'Moazzamjahi Market S.O', delivery_status: 'Non-Delivery' }
      ]
    }
  ];

  for (const seed of seeds) {
    await savePincodeWithPostOffices(
      seed.pincode,
      seed.state,
      seed.district,
      seed.city,
      seed.postOffices,
      'seed'
    );
  }

  console.log('Seeding completed successfully.');
}

// Lookup PIN code and its post offices
async function getPincodeWithPostOffices(pincode) {
  const database = await getDB();
  
  // Single fast query for pincode details (indexed lookup)
  const pinDetails = await database.get(
    'SELECT * FROM pincodes WHERE pincode = ?;',
    pincode
  );

  if (!pinDetails) {
    return null;
  }

  // Get corresponding post offices
  const postOffices = await database.all(
    'SELECT name, delivery_status FROM post_offices WHERE pincode = ?;',
    pincode
  );

  return {
    pincode: pinDetails.pincode,
    state: pinDetails.state,
    district: pinDetails.district,
    city: pinDetails.city,
    source: pinDetails.source,
    post_offices: postOffices
  };
}

// Save PIN code and post offices transactionally
async function savePincodeWithPostOffices(pincode, state, district, city, postOffices, source = 'api') {
  const database = await getDB();

  // Run in a transaction for data integrity and speed
  await database.run('BEGIN TRANSACTION;');
  try {
    // Insert/Replace main pincode entry
    await database.run(
      `INSERT OR REPLACE INTO pincodes (pincode, state, district, city, source) 
       VALUES (?, ?, ?, ?, ?);`,
      [pincode, state, district, city, source]
    );

    // Delete existing post offices for this pincode if replacing
    await database.run('DELETE FROM post_offices WHERE pincode = ?;', pincode);

    // Insert new post offices
    const insertPOStmt = await database.prepare(
      'INSERT INTO post_offices (pincode, name, delivery_status) VALUES (?, ?, ?);'
    );

    for (const po of postOffices) {
      await insertPOStmt.run([pincode, po.name, po.delivery_status || po.DeliveryStatus || '']);
    }
    await insertPOStmt.finalize();

    await database.run('COMMIT;');
    console.log(`Saved PIN code ${pincode} (${source}) with ${postOffices.length} post offices.`);
  } catch (error) {
    await database.run('ROLLBACK;');
    console.error(`Error saving PIN code ${pincode} into database:`, error);
    throw error;
  }
}

// Bulk Import multiple PIN codes inside a single transaction
async function bulkImportPincodes(pincodeList, source = 'excel_upload') {
  const database = await getDB();
  
  await database.run('BEGIN TRANSACTION;');
  try {
    const insertPinStmt = await database.prepare(
      `INSERT OR REPLACE INTO pincodes (pincode, state, district, city, source) 
       VALUES (?, ?, ?, ?, ?);`
    );

    const deletePOStmt = await database.prepare(
      'DELETE FROM post_offices WHERE pincode = ?;'
    );

    const insertPOStmt = await database.prepare(
      'INSERT INTO post_offices (pincode, name, delivery_status) VALUES (?, ?, ?);'
    );

    for (const item of pincodeList) {
      await insertPinStmt.run([item.pincode, item.state, item.district, item.city, source]);
      await deletePOStmt.run([item.pincode]);
      for (const po of item.postOffices) {
        await insertPOStmt.run([item.pincode, po.name, po.delivery_status || '']);
      }
    }

    await insertPinStmt.finalize();
    await deletePOStmt.finalize();
    await insertPOStmt.finalize();

    await database.run('COMMIT;');
    console.log(`Bulk imported ${pincodeList.length} PIN codes inside a single transaction.`);
    return pincodeList.length;
  } catch (error) {
    await database.run('ROLLBACK;');
    console.error('Error during bulk database import:', error);
    throw error;
  }
}

// Get database summary stats for dashboards
async function getDatabaseStats() {
  const database = await getDB();
  try {
    const pincodeCount = await database.get('SELECT COUNT(*) as count FROM pincodes;');
    const poCount = await database.get('SELECT COUNT(*) as count FROM post_offices;');
    const sourceStats = await database.all(
      'SELECT source, COUNT(*) as count FROM pincodes GROUP BY source;'
    );

    return {
      success: true,
      stats: {
        totalPincodes: pincodeCount.count,
        totalPostOffices: poCount.count,
        sources: sourceStats.reduce((acc, curr) => {
          acc[curr.source] = curr.count;
          return acc;
        }, {})
      }
    };
  } catch (error) {
    console.error('Error getting database stats:', error);
    return { success: false, error: error.message };
  }
}

module.exports = {
  initDatabase,
  getPincodeWithPostOffices,
  savePincodeWithPostOffices,
  bulkImportPincodes,
  getDatabaseStats
};
