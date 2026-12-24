# Student import

Students → **Import students**. One workflow for every format: upload a file, check the students that were found,
fix anything marked, confirm. Nothing is saved until you confirm.

## Supported files

| Format | How it is read | Notes |
|---|---|---|
| **CSV** | Columns, by heading | UTF-8 text. Binary files are refused. |
| **XLSX** | Columns, by heading | Every sheet with a name or mobile column is read. Not .xls, .ods or .zip. |
| **PDF (typed)** | The PDF's own text, as a table | Only tables with a name or mobile column are read; attendance, menus and other tables are skipped. |
| **PDF (scanned)** | OCR (Tesseract, on our server) | Used when the PDF has no text. At most 8 pages. |
| **JPG / PNG** | OCR | A clear, well-lit photo of the whole list. |

Limits: 6 MB per file, 500 students per import, 30 PDF pages. Files are read in memory, never stored, and responses
are not cacheable. The type is decided from the file's content, not its name.

## Fields

| Field | Headings recognised (examples) | Saved today? |
|---|---|---|
| Full name | Name, Student name, Full name | **Yes** (required) |
| Mobile number | Mobile, Phone, Contact, WhatsApp | **Yes** (required) |
| Email | Email, E-mail | No |
| Parent/guardian name | Guardian name, Parent name | No |
| Parent/guardian mobile | Guardian mobile, Parent phone | No |
| Joining date | Joining date, DOJ, Admission date | No |
| Meal plan | Meal plan, Plan | No |
| Monthly fee | Monthly fee, Fees | No |
| Room / hostel | Room, Hostel | No |

Only the name and mobile number can be saved: a student record has nowhere to keep the rest yet. The other fields are
read, checked and shown, and the report lists which were **not stored**. Saving them needs a new table (a migration),
which has not been added.

## Checks

* Name and Indian mobile number are required. Numbers are normalised to +91…; a leading 0 or a wrong length is
  **invalid**, never repaired.
* Nothing is invented: a missing mobile number, email or date stays empty and is marked. No placeholder numbers or
  emails are ever created.
* Email, guardian number, joining date (DD/MM/YYYY or YYYY-MM-DD; a two-digit year is refused) and fee are checked;
  unlikely values are marked **check**.
* **Duplicates** are set aside: the same number earlier in the file, or a student this mess already has. An existing
  student is never overwritten. Importing the same file again only skips.
* Everything is checked again on the server when you confirm. Students are enrolled one at a time by the normal
  enrolment rules, so a partly valid file imports its valid rows and reports each other row with its reason.
* Only the signed-in messwala of the mess can use it; other messes' students are never searched or revealed.

## Read this if rows fail

* "No students were found": each student needs at least a mobile number (or an email) on its row.
* A PDF that holds a whole dataset (students, attendance, fees…) is read for its student table only. If that table has
  no mobile numbers, every student is shown as needing a mobile number; type them into the preview.
* Scans and photos: use a sharp image; the preview warns when the text is hard to read. Check every value.

## Server logs

Student import logs contain only counts, the format, the method, timings and error codes. Never a name, a number or
any text from the file.

## Endpoints (messwala of the mess)

`POST /api/v1/messes/:messId/student-import/preview` · `/check` · `/confirm`
