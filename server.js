const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
const multer = require('multer');
const XLSX = require('xlsx');
const { performance } = require('perf_hooks');
const { 
  initDatabase, 
  getPincodeWithPostOffices, 
  savePincodeWithPostOffices,
  bulkImportPincodes,
  getDatabaseStats
} = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

// Configure multer to store file uploads as memory buffers
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB limit
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Initialize Database on Startup
initDatabase()
  .then(() => console.log('SQLite database initialized successfully.'))
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });

// PIN Code Validation API Endpoint
app.get('/api/validate/:pincode', async (req, res) => {
  const { pincode } = req.params;
  const startTime = performance.now();
  
  const executionLogs = [];
  const metrics = {
    formatValidated: false,
    localLookupTimeMs: 0,
    localHit: false,
    apiCallTimeMs: 0,
    apiHit: false,
    dbWriteTimeMs: 0,
    totalTimeMs: 0
  };

  try {
    // 1. Input Format Validation
    // - Exactly 6 numeric digits
    // - Does not start with 0
    const formatRegex = /^[1-9]\d{5}$/;
    if (!formatRegex.test(pincode)) {
      executionLogs.push({
        step: 'Format Validation',
        status: 'Failed',
        message: `PIN code '${pincode}' is invalid. It must be exactly 6 numeric digits and cannot start with 0.`
      });

      return res.status(400).json({
        success: false,
        message: 'Invalid PIN code format. It must be exactly 6 digits and cannot start with 0.',
        logs: executionLogs,
        metrics: { ...metrics, totalTimeMs: performance.now() - startTime }
      });
    }

    metrics.formatValidated = true;
    executionLogs.push({
      step: 'Format Validation',
      status: 'Passed',
      message: `PIN code format is valid: matches exactly 6 digits and starts with a non-zero digit.`
    });

    // 2. Search in the Local PIN Code Dataset
    const localDbStart = performance.now();
    const localResult = await getPincodeWithPostOffices(pincode);
    const localDbEnd = performance.now();
    metrics.localLookupTimeMs = parseFloat((localDbEnd - localDbStart).toFixed(2));

    if (localResult) {
      metrics.localHit = true;
      executionLogs.push({
        step: 'Local DB Lookup',
        status: 'Hit',
        message: `Found in local database in ${metrics.localLookupTimeMs} ms (Source: ${localResult.source}).`
      });

      metrics.totalTimeMs = parseFloat((performance.now() - startTime).toFixed(2));
      return res.json({
        success: true,
        pincode: localResult.pincode,
        state: localResult.state,
        district: localResult.district,
        city: localResult.city,
        country: 'India',
        post_offices: localResult.post_offices,
        source: localResult.source,
        metrics,
        logs: executionLogs
      });
    }

    // Cache Miss
    executionLogs.push({
      step: 'Local DB Lookup',
      status: 'Miss',
      message: `Not found in local SQLite database (took ${metrics.localLookupTimeMs} ms). Triggering fallback.`
    });

    // 3. Fallback to the India Post API
    const apiStart = performance.now();
    let apiResponse;
    try {
      apiResponse = await axios.get(`https://api.postalpincode.in/pincode/${pincode}`, {
        timeout: 8000 // 8 second timeout
      });
    } catch (apiErr) {
      const apiEnd = performance.now();
      metrics.apiCallTimeMs = parseFloat((apiEnd - apiStart).toFixed(2));
      
      executionLogs.push({
        step: 'India Post API Fallback',
        status: 'Error',
        message: `External API call failed or timed out after ${metrics.apiCallTimeMs} ms. Details: ${apiErr.message}`
      });

      return res.status(502).json({
        success: false,
        message: 'India Post API is currently unreachable. Please try again later.',
        logs: executionLogs,
        metrics: { ...metrics, totalTimeMs: performance.now() - startTime }
      });
    }

    const apiEnd = performance.now();
    metrics.apiCallTimeMs = parseFloat((apiEnd - apiStart).toFixed(2));

    const apiData = apiResponse.data;

    // 4. Validate the India Post Response
    if (!Array.isArray(apiData) || apiData[0].Status !== 'Success' || !apiData[0].PostOffice) {
      const apiMessage = (apiData && apiData[0] && apiData[0].Message) || 'No records found';
      executionLogs.push({
        step: 'India Post API Fallback',
        status: 'NoRecord',
        message: `India Post API completed in ${metrics.apiCallTimeMs} ms but returned: "${apiMessage}".`
      });

      return res.status(404).json({
        success: false,
        message: `PIN code not found in India Post. Details: ${apiMessage}`,
        logs: executionLogs,
        metrics: { ...metrics, totalTimeMs: performance.now() - startTime }
      });
    }

    metrics.apiHit = true;
    const postOfficesRaw = apiData[0].PostOffice;
    
    // Extract state, district, city (Block/Division) from the first post office
    const representativePO = postOfficesRaw[0];
    const state = representativePO.State;
    const district = representativePO.District;
    // Map Circle, Division, or Block to City/Tehsil
    const city = representativePO.Block && representativePO.Block !== 'NA' 
      ? representativePO.Block 
      : representativePO.District;

    executionLogs.push({
      step: 'India Post API Fallback',
      status: 'Hit',
      message: `Successfully validated via India Post API (took ${metrics.apiCallTimeMs} ms). Found ${postOfficesRaw.length} post offices in ${city}, ${district}, ${state}.`
    });

    // 5. Update the Local Dataset Automatically
    const dbWriteStart = performance.now();
    
    // Normalize post offices array for storage
    const normalizedPOs = postOfficesRaw.map(po => ({
      name: po.Name,
      delivery_status: po.DeliveryStatus
    }));

    await savePincodeWithPostOffices(pincode, state, district, city, normalizedPOs, 'api_cached');
    
    const dbWriteEnd = performance.now();
    metrics.dbWriteTimeMs = parseFloat((dbWriteEnd - dbWriteStart).toFixed(2));
    
    executionLogs.push({
      step: 'Update Local DB',
      status: 'Success',
      message: `Cached data into local SQLite database in ${metrics.dbWriteTimeMs} ms for future immediate queries.`
    });

    metrics.totalTimeMs = parseFloat((performance.now() - startTime).toFixed(2));

    // 6. Return the Final Response
    return res.json({
      success: true,
      pincode,
      state,
      district,
      city,
      country: 'India',
      post_offices: normalizedPOs,
      source: 'api_cached',
      metrics,
      logs: executionLogs
    });

  } catch (error) {
    console.error('Unhandled server error during validation:', error);
    metrics.totalTimeMs = parseFloat((performance.now() - startTime).toFixed(2));
    
    executionLogs.push({
      step: 'Server Error',
      status: 'Error',
      message: `An unexpected server error occurred: ${error.message}`
    });

    return res.status(500).json({
      success: false,
      message: 'Internal server error during validation lookup.',
      logs: executionLogs,
      metrics
    });
  }
});

// Admin Route: Get database statistics
app.get('/api/admin/stats', async (req, res) => {
  const statsResult = await getDatabaseStats();
  if (statsResult.success) {
    return res.json(statsResult);
  } else {
    return res.status(500).json(statsResult);
  }
});

// Admin Route: Upload and parse Excel pincode sheets in-memory
app.post('/api/admin/upload-excel', upload.single('file'), async (req, res) => {
  const startTime = performance.now();
  const importLogs = [];

  if (!req.file) {
    return res.status(400).json({
      success: false,
      message: 'No file uploaded. Please select a valid Excel sheet (.xlsx).'
    });
  }

  importLogs.push({ 
    step: 'Upload', 
    status: 'Success', 
    message: `Received uploaded file: "${req.file.originalname}" (${(req.file.size / 1024).toFixed(1)} KB)` 
  });

  try {
    const parseStart = performance.now();
    
    // 1. Read workbook from memory buffer
    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    
    // 2. Convert to JSON rows
    const rows = XLSX.utils.sheet_to_json(worksheet);
    const parseTimeMs = parseFloat((performance.now() - parseStart).toFixed(2));
    
    if (rows.length === 0) {
      importLogs.push({ step: 'Parsing', status: 'Failed', message: 'The uploaded spreadsheet is empty.' });
      return res.status(400).json({ success: false, message: 'The uploaded Excel sheet contains no rows.', logs: importLogs });
    }

    importLogs.push({ 
      step: 'Parsing', 
      status: 'Success', 
      message: `Parsed sheet "${sheetName}" in ${parseTimeMs} ms. Found ${rows.length} total rows.` 
    });

    // 3. Map/Normalize Column Headers dynamically (case-insensitive)
    const getHeaderKey = (row, possibilities) => {
      const keys = Object.keys(row);
      for (const pos of possibilities) {
        const match = keys.find(k => k.toLowerCase().replace(/[\s_-]/g, '') === pos.toLowerCase());
        if (match) return match;
      }
      return null;
    };

    const firstRow = rows[0];
    const pincodeKey = getHeaderKey(firstRow, ['pincode', 'pincodes', 'pin', 'pincodecode']);
    const stateKey = getHeaderKey(firstRow, ['state', 'statename', 'states']);
    const districtKey = getHeaderKey(firstRow, ['district', 'districtname', 'districts']);
    const officeNameKey = getHeaderKey(firstRow, ['officename', 'postoffice', 'poname', 'office', 'postofficename']);
    const cityKey = getHeaderKey(firstRow, ['taluk', 'block', 'city', 'tehsil', 'division']);
    const deliveryStatusKey = getHeaderKey(firstRow, ['deliverystatus', 'delivery', 'status']);

    if (!pincodeKey || !stateKey || !districtKey || !officeNameKey) {
      const errorMsg = 'Missing required columns in Excel sheet. Ensure columns for Pincode, State, District, and Post Office Name exist.';
      importLogs.push({ 
        step: 'Mapping', 
        status: 'Failed', 
        message: `${errorMsg} Detected: PIN(${pincodeKey || 'None'}), State(${stateKey || 'None'}), District(${districtKey || 'None'}), Office(${officeNameKey || 'None'})` 
      });
      return res.status(400).json({ success: false, message: errorMsg, logs: importLogs });
    }

    importLogs.push({ 
      step: 'Mapping', 
      status: 'Success', 
      message: `Mapped headers: PIN -> "${pincodeKey}", State -> "${stateKey}", District -> "${districtKey}", Office -> "${officeNameKey}"` 
    });

    // 4. Group rows by PIN Code (for 1-to-many relationship)
    const pincodeGroups = {};
    let skippedRows = 0;

    for (const row of rows) {
      let pin = String(row[pincodeKey] || '').trim();
      
      // Clean and validate format: 6 digits, non-zero start
      if (!/^[1-9]\d{5}$/.test(pin)) {
        skippedRows++;
        continue; 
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

    const uniquePins = Object.values(pincodeGroups);
    importLogs.push({
      step: 'Grouping',
      status: 'Success',
      message: `Grouped data into ${uniquePins.length} unique valid PIN codes. Skipped ${skippedRows} rows with invalid format.`
    });

    // 5. Bulk Transaction Write to SQLite
    const dbWriteStart = performance.now();
    await bulkImportPincodes(uniquePins, 'excel_upload');
    const dbWriteTimeMs = parseFloat((performance.now() - dbWriteStart).toFixed(2));

    importLogs.push({
      step: 'Database Write',
      status: 'Success',
      message: `Bulk imported ${uniquePins.length} PIN codes and their post offices in ${dbWriteTimeMs} ms.`
    });

    const totalTimeMs = parseFloat((performance.now() - startTime).toFixed(2));
    return res.json({
      success: true,
      message: `Successfully imported ${uniquePins.length} unique PIN codes from sheet!`,
      uniquePincodesCount: uniquePins.length,
      skippedRowsCount: skippedRows,
      logs: importLogs,
      metrics: {
        parseTimeMs,
        dbWriteTimeMs,
        totalTimeMs
      }
    });

  } catch (error) {
    console.error('Excel upload parsing error:', error);
    importLogs.push({ step: 'Import', status: 'Error', message: `Server error during import: ${error.message}` });
    return res.status(500).json({
      success: false,
      message: 'Failed to process Excel import due to server error.',
      logs: importLogs
    });
  }
});

// Global Error Handler to intercept Multer errors and others, returning JSON
app.use((err, req, res, next) => {
  console.error('Global Error Handler:', err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      message: `File upload error: ${err.message}. If the file is too large, note that the limit is 100MB.`,
      logs: [{ step: 'Upload', status: 'Failed', message: `Multer Error: ${err.message}` }]
    });
  }
  return res.status(500).json({
    success: false,
    message: err.message || 'Internal server error.',
    logs: [{ step: 'Server', status: 'Error', message: err.message }]
  });
});

// Serve frontend SPA index for any unrecognized route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Server
app.listen(PORT, () => {
  console.log(`==================================================`);
  console.log(` PIN Code Validator Server listening on port ${PORT} `);
  console.log(` Web Interface: http://localhost:${PORT}          `);
  console.log(`==================================================`);
});
