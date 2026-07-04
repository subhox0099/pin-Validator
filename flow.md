# Developer Onboarding Guide: PIN Code Validation System

Welcome! This guide explains the architecture, execution flows, and folder structure of this PIN Code Validation project so you can start contributing right away.

---

## 1. High-Level Architecture

The system is designed as a high-performance **hybrid-caching validation service**:

```mermaid
graph TD
    User([User Types PIN]) --> Debounce[450ms Debounce]
    Debounce --> FormCheck{Format Check}
    FormCheck -- Invalid --> ErrUI[Display 'Wrong PIN Code']
    FormCheck -- Valid --> API[API Query: GET /api/validate/:pin]
    API --> SQLCheck{Local SQLite Lookup}
    SQLCheck -- Hit ~1ms --> Client[Return State, City, Country, Areas]
    SQLCheck -- Miss --> ExtAPI[Query India Post API]
    ExtAPI -- Valid PIN ~1300ms --> Cache[Auto-Save to SQLite Database]
    Cache --> Client
    ExtAPI -- Invalid PIN --> ErrUI
```

---

## 2. Step-by-Step Execution Flows

### A. The User Lookup Flow (Right vs. Wrong PIN)
1. **Frontend Capture ([app.js](file:///c:/Users/LOQ/Desktop/api%20validation/public/app.js)):**
   - The user types digits. The input listener filters out non-numeric keys and counts characters.
   - Once exactly **6 characters** are reached, a **450 ms debounce timer** is started. This prevents spamming the API while the user is editing.
2. **Backend Format Check ([server.js](file:///c:/Users/LOQ/Desktop/api%20validation/server.js)):**
   - Hitting `/api/validate/:pincode` triggers a regex check: `/^[1-9]\d{5}$/` (exactly 6 digits, cannot start with `0`).
   - If format fails, returns `400 Bad Request` instantly.
3. **Local Database Query ([database.js](file:///c:/Users/LOQ/Desktop/api%20validation/database.js)):**
   - Performs a query on the `pincodes` table. The `pincode` column is the **Primary Key (indexed)**, assuring O(1)/O(log N) lookup speeds.
   - **Cache Hit:** If found, queries the linked `post_offices` table, wraps the results, and returns them in **~1 ms** with `source: "seed"` or `source: "excel_upload"`.
4. **External API Fallback (Cache Miss):**
   - If not in database, the server queries the India Post API: `https://api.postalpincode.in/pincode/{pincode}`.
   - **Valid Response (Right):** The server parses the response, extracts State, District, City, and all Post Office names.
   - **Database Insertion:** The server calls `savePincodeWithPostOffices` inside a database transaction to cache the data, and returns the details with `source: "api_cached"`.
   - **Invalid Response (Wrong):** If the API reports no records found, it returns `404 Not Found`.

---

### B. The Admin Excel Import Flow
Admins can upload spreadsheets containing thousands of PIN code mappings to pre-populate the database:

1. **Upload:** Admin drops `.xlsx` file on `/admin.html`. The client uploads it via `FormData` as a multipart file named `file`.
2. **In-Memory Parsing:** Multer receives the file as a buffer in memory. SheetJS (`xlsx`) parses it in-memory, avoiding any slow disk reads/writes.
3. **Dynamic Column Mapping:** The server inspects the first row and dynamically maps columns using case-insensitive matches (e.g. mapping `"PIN Code"` or `"Pin"` to the pincode field).
4. **Relational Grouping:** Rows are grouped by PIN code so that multiple areas under the same PIN are collected into an array.
5. **Bulk Transaction Write:** The server opens a **single database transaction** (`BEGIN TRANSACTION`) to insert thousands of PIN records and post offices in one execution chunk. This takes SQLite insert speeds from ~100 records/sec to **~10,000+ records/sec**.

---

## 3. Directory Map & File Guide

Here is where different features live:

```
├── pincodes.db               # SQLite database file containing cached & seeded records
├── database.js               # Database schemas, connections, and transactional database helpers
├── server.js                 # Express server endpoints, multer buffer configs, and error interceptors
├── import_excel.js           # CLI utility script to import local "pincodes.xlsx" file (terminal use)
├── package.json              # App dependencies (express, cors, multer, xlsx, sqlite, axios)
└── public/                   # Frontend assets served statically by Express
    ├── index.html            # Main User Validator page UI
    ├── app.js                # State manager, debounce controller, results builder for validator
    ├── admin.html            # Admin Excel Upload dashboard UI
    ├── admin.js              # Drag-drop listener, stats aggregator, upload builder for admin
    └── style.css             # Glassmorphism design styling rules
```

---

## 4. Key Implementation Details for Developers

* **Performance Telemetry:** The server uses Node's `perf_hooks` (`performance.now()`) to track parsing and write speeds, returning them in the response JSON. The client prints these logs to the visual console logs.
* **Global Error Handling:** All errors inside Express middleware or routes are captured by a custom global error handler at the bottom of `server.js`. This guarantees that if the server fails, it will return a clean JSON response with the error details instead of crashing the frontend with an HTML error page.
* **Native Fetch API:** The frontend and test scripts use native modern `fetch()` and `FormData` capabilities, eliminating dependencies on jQuery or other HTTP wrapper modules.
