/* mod-tools.js - rarely used POS tools, loaded on first use by pos.html.
   Contents: Excel stock import, Sale Register export, bulk print / bulk PDF, device management screen.
   Keep this file in the SAME folder as pos.html. */
window.__mod_tools='2026-12-24a';

        async function loadExcel() {
            try { await loadLib('xlsx'); } catch (e) {
                showCustomAlert('Could not load the spreadsheet library. Check your internet and try again.');
                document.getElementById('excel-file').value = '';
                return;
            }
            if (!checkPin()) {
                document.getElementById('excel-file').value = '';
                return;
            }
            const fileInput = document.getElementById('excel-file');
            const file = fileInput.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = function(e) {
                const data = new Uint8Array(e.target.result);
                const workbook = XLSX.read(data, {type: 'array'});
                const sheet = workbook.Sheets[workbook.SheetNames[0]];
                const json = XLSX.utils.sheet_to_json(sheet, {header: 1});
                _importSheetRows(json);
                document.getElementById('excel-file').value = ''; // Also reset on cancel so same file can be re-selected
            };
            reader.readAsArrayBuffer(file);
        }

        // Shared by Upload Excel and Fetch Tags: takes the sheet as an array of rows (first heading row found automatically)
        function _importSheetRows(json) {
                // Raw barcode-software exports start with a title row ("Tag Stock") and blank lines before the
                // headings, so look for the real heading row instead of assuming it is the first line.
                const _normH = h => (h == null ? '' : String(h)).trim().toLowerCase();
                let headerRow = 0, _bestCells = 0;
                for (let r = 0; r < Math.min(json.length, 30); r++) {
                    const cells = (json[r] || []).map(_normH);
                    if (!cells.some(c => ['tag no', 'tagno', 'barcode'].includes(c))) continue;
                    const n = cells.filter(c => c).length;
                    if (n > _bestCells) { _bestCells = n; headerRow = r; }
                }
                const headers = (json[headerRow] || []).map(_normH);
                const cols = {
                    tagNo: findColumn(headers, ['tag no', 'tagno', 'barcode']),
                    itemName: findColumn(headers, ['item name', 'name', 'product name', 'item']),
                    // MODIFIED: Added Size column search
                    size: findColumn(headers, ['size', 'ring size', 'bangle size', 'measure']),
                    grossWeight: findColumn(headers, ['gr. wt.', 'gr wt', 'gross weight', 'gross wt', 'grossweight']),
                    netWeight: findColumn(headers, ['n. wt.', 'n wt', 'net weight', 'net wt', 'netweight']),
                    makingPct: findColumn(headers, ['making (%)', 'making%', 'making percent']),
                    wastage: findColumn(headers, ['wastage (%)', 'wastage%', 'wastage percent', 'wastage', 'making (wastage)']),
                    mGram: findColumn(headers, ['making (per g)', 'making per g', 'making/g', 'mc/g']),
                    mPc: findColumn(headers, ['making (per pc)', 'making per pc', 'making/pc', 'mc/pc']),
                    mrp: findColumn(headers, ['mrp', 'price', 'selling price', 'final price']),
                    otherCharge: findColumn(headers, ['other charge', 'other', 'extra charge']),
                    metal: findColumn(headers, ['metal']),
                    stamp: findColumn(headers, ['stamp']),
                    huid: findColumn(headers, ['huid', 'huid no', 'huid number', 'hallmark unique id']),
                    design: findColumn(headers, ['design', 'design no', 'design no.', 'design name', 'design code']),
                    vouchNo: findColumn(headers, ['vou no', 'vou no.', 'vouno', 'vouch no', 'vouch no.', 'vouchno', 'voucher no', 'voucher no.', 'voucherno']),
                    voucherType: findColumn(headers, ['vou type', 'vou type.', 'voutype', 'voucher type', 'vouchertype', 'vch type', 'vch. type']),
                    tagDate: findColumn(headers, ['vou date', 'vou date.', 'tag date', 'voucher date'])
                };
                if (cols.tagNo === -1) {
                    document.getElementById('excel-info').innerHTML = '<p style="color:red;">Error: Tag No column required</p>';
                    return;
                }
                let count = 0;
                let newProductData = {};
                let skippedTotals = 0, mrpCleared = 0, metalAuto = 0; const badKeyRows = [];
                const unknownStamps = new Set();
                const _cellTxt = (row, c) => (c !== -1 && row[c] != null) ? row[c].toString().trim() : '';
                // Fallback only when a stamp is not in the rates tables (the rates tables are checked first)
                const _guessMetal = st => /\d\s*K\b|\bK\s*\d|GOLD|\b(916|750|585)\b/.test(st) ? 'gold' : (/^S\s*\d|SIL|\b925\b/.test(st) ? 'silver' : '');
                for (let i = headerRow + 1; i < json.length; i++) {
                    const row = json[i] || [];
                    const tagNo = (row[cols.tagNo] || '').toString().trim().toUpperCase();
                    if (!tagNo) continue;
                    if (_fbBadKey(tagNo)) { badKeyRows.push(tagNo); continue; } // cannot be stored in Firebase — skipped and reported below
                    // Summary line at the bottom of the export: a bare number (the piece count) in the tag column
                    // with no item name, or a line that starts with "Total" — not a real item.
                    const _nameTxt = _cellTxt(row, cols.itemName);
                    if (/^(GRAND\s+)?TOTAL\b/.test(tagNo) || /^(grand\s+)?total\b/i.test(_nameTxt) || (!_nameTxt && /^\d+(\.\d+)?$/.test(tagNo))) { skippedTotals++; continue; }
                    // Stamp present → MRP is ignored; metal follows the stamp (no stamp → silver unless the sheet says otherwise)
                    const _stamp = _cellTxt(row, cols.stamp).toUpperCase();
                    let _metal = _cellTxt(row, cols.metal).toLowerCase();
                    _metal = /gold/.test(_metal) ? 'gold' : (/silver/.test(_metal) ? 'silver' : '');
                    const _sheetMetal = _metal;
                    let _mrp = cols.mrp !== -1 ? parseFloat(row[cols.mrp]) || 0 : 0;
                    if (_stamp) {
                        const inG = !!(rates.gold && rates.gold[_stamp] !== undefined), inS = !!(rates.silver && rates.silver[_stamp] !== undefined);
                        _metal = (inG && !inS) ? 'gold' : (inS && !inG) ? 'silver' : (_metal || _guessMetal(_stamp));
                        if (_mrp > 0) mrpCleared++;
                        _mrp = 0;
                        if (!_metal || !(rates[_metal] && rates[_metal][_stamp] !== undefined)) unknownStamps.add(_stamp);
                    } else if (!_metal) {
                        _metal = 'silver';
                    }
                    if (_metal !== _sheetMetal) metalAuto++;
                    const grossWt = cols.grossWeight !== -1 ? parseFloat(row[cols.grossWeight]) || 0 : 0;
                    const netWt = cols.netWeight !== -1 ? parseFloat(row[cols.netWeight]) || 0 : grossWt;
                    newProductData[tagNo] = {
                        itemName: cols.itemName !== -1 ? (row[cols.itemName] || '').toString().trim() : '',
                        // MODIFIED: Added Size storage logic
                        size: cols.size !== -1 ? (row[cols.size] || '').toString().trim() : '',
                        grossWeight: grossWt,
                        netWeight: netWt,
                        makingPercent: cols.makingPct !== -1 ? parseFloat(row[cols.makingPct]) || 0 : 0,
                        makingWastage: cols.wastage !== -1 ? parseFloat(row[cols.wastage]) || 0 : 0,
                        makingPerGram: cols.mGram !== -1 ? parseFloat(row[cols.mGram]) || 0 : 0,
                        makingPerPc: cols.mPc !== -1 ? parseFloat(row[cols.mPc]) || 0 : 0,
                        mrp: _mrp,
                        otherCharge: cols.otherCharge !== -1 ? parseFloat(row[cols.otherCharge]) || 0 : 0,
                        metal: _metal,
                        stamp: _stamp,
                        HUID: cols.huid !== -1 ? (row[cols.huid] || '').toString().trim().toUpperCase() : '',
                        design: cols.design !== -1 ? (row[cols.design] || '').toString().trim() : '',
                        vouchNo: cols.vouchNo !== -1 ? (row[cols.vouchNo] || '').toString().trim() : '',
                        voucherType: cols.voucherType !== -1 ? (row[cols.voucherType] || '').toString().trim() : '',
                        tagDate: cols.tagDate !== -1 ? (row[cols.tagDate] || '').toString().trim().slice(0, 10) : ''
                    };
                    count++;
                }

                // --- SAFETY CONFIRMATION BEFORE OVERWRITE ---
                const currentCount = Object.keys(productData).filter(k => !_tgIsTg(productData[k])).length;
                const _notes = [];
                if (headerRow > 0) _notes.push(`Headings found on line ${headerRow + 1} (title/blank lines above were ignored)`);
                if (badKeyRows.length) _notes.push(`<span style="color:#C62828;"><b>${badKeyRows.length} row${badKeyRows.length > 1 ? 's' : ''} skipped</b> — barcode contains a character that cannot be saved (. # $ [ ] /): ${badKeyRows.slice(0, 10).map(x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;')).join(', ')}${badKeyRows.length > 10 ? ' …' : ''}. Fix these in the sheet and import again.</span>`);
                if (skippedTotals) _notes.push(`${skippedTotals} total/summary line${skippedTotals > 1 ? 's' : ''} skipped`);
                if (mrpCleared) _notes.push(`MRP ignored on ${mrpCleared} stamped item${mrpCleared > 1 ? 's' : ''}`);
                if (metalAuto) _notes.push(`Metal set automatically on ${metalAuto} item${metalAuto > 1 ? 's' : ''}`);
                if (unknownStamps.size) _notes.push(`<span style="color:#C62828;">Stamps with no rate set up: ${Array.from(unknownStamps).join(', ')} — add them in Update Rates</span>`);
                showCustomConfirm(
                    `This will REPLACE your entire product list (${currentCount} items) with ${count} new items from Excel.` + (_notes.length ? `<div style="text-align:left; font-size:12px; margin-top:8px;">• ${_notes.join('<br>• ')}</div>` : '') + `<div style="margin-top:8px;">Proceed?</div>`,
                    'Confirm Replacement',
                    () => {
                        productData = newProductData;
                        _tgMerge();
                        productDataImportedAt = Date.now();
                        saveAllDataToCloud();
                        invSyncCatalogueAvailability();
                        document.getElementById('excel-info').innerHTML = `<p>Successfully loaded ${count} products.</p>`;
                        const _fi = document.getElementById('excel-file'); if (_fi) _fi.value = ''; // Reset after confirm so same file can be re-selected
                    }
                );
        }

        function invOpenBulkPrint() {
            document.getElementById('inv-bulk-print-modal').style.display = 'flex';
            invRenderBulkPrintList();
        }

        function invCloseBulkPrint() {
            document.getElementById('inv-bulk-print-modal').style.display = 'none';
        }

        // Builds the checklist from the same track/search-filtered set History itself
        // shows, plus an optional date range, so "according to my need" can mean
        // "everything matching my current search" or "everything in these dates".
        function invRenderBulkPrintList() {
            const c = document.getElementById('inv-bulk-print-list');
            if (!c) return;
            const q = (document.getElementById('inv-hist-search')?.value || '').toLowerCase();
            const fromV = document.getElementById('inv-bulk-from')?.value || '';
            const toV = document.getElementById('inv-bulk-to')?.value || '';

            let items = invoiceHistory.filter(inv => {
                if (inv.track !== currentInvTrack) return false;
                if (inv.track === 'B' && !invTrackBUnlocked) return false;
                if (q) {
                    const itemHay = (inv.items || []).map(it => [it.barcode, it.huid].join(' ')).join(' ');
                    const _amtR = Math.round(inv.totals?.rounded || 0);
                    const hay = [inv.billNo, inv.custName, inv.custMob, inv.custAddr, itemHay, _amtR, _amtR.toLocaleString('en-IN')].join(' ').toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                if (fromV || toV) {
                    const d = new Date(inv.timestamp);
                    const dOnly = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                    if (fromV && dOnly < fromV) return false;
                    if (toV && dOnly > toV) return false;
                }
                return true;
            });

            const _histNum = (inv) => {
                const m = String(inv.billNo || '').match(/(\d+)\s*$/);
                return m ? parseInt(m[1], 10) : NaN;
            };
            items.sort((a, b) => {
                // Track B: bills that also go to Track A borrow Track A's number (e.g. 394 while B's own
                // sequence is at 414), so number order would bury them. B is listed strictly newest-first by time.
                if (currentInvTrack === 'B') return new Date(b.timestamp || 0) - new Date(a.timestamp || 0);
                const na = _histNum(a), nb = _histNum(b);
                if (!isNaN(na) && !isNaN(nb) && na !== nb) return nb - na;
                return new Date(b.timestamp || 0) - new Date(a.timestamp || 0);
            });

            if (!items.length) {
                c.innerHTML = '<div style="text-align:center;color:#999;font-size:13px;padding:16px 0;">No invoices match</div>';
                _invBulkUpdateCount();
                return;
            }

            c.innerHTML = items.map(inv => {
                const dt = new Date(inv.timestamp);
                const ds = dt.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
                const amt = Math.round(inv.totals?.rounded || 0);
                return `<label style="display:flex;align-items:center;gap:10px;padding:8px 4px;border-bottom:1px solid #f0f0f0;cursor:pointer;font-size:13px;">
                  <input type="checkbox" class="inv-bulk-chk" value="${inv.id}" onchange="_invBulkUpdateCount()" style="width:16px;height:16px;flex-shrink:0;margin:0;">
                  <span style="flex:1;">
                    <span style="font-weight:700;">${invEscH(inv.custName||'—')}</span>
                    <span style="color:#999;"> · ${inv.billNo} · ${ds}${_invTimeSuffix(inv.track, inv.timestamp)}</span>
                  </span>
                  <span style="font-weight:700;color:var(--green);">₹${amt.toLocaleString('en-IN')}</span>
                </label>`;
            }).join('');
            _invBulkUpdateCount();
        }

        function invBulkSelectAll(check) {
            document.querySelectorAll('.inv-bulk-chk').forEach(el => el.checked = check);
            _invBulkUpdateCount();
        }

        function _invBulkUpdateCount() {
            const n = document.querySelectorAll('.inv-bulk-chk:checked').length;
            const btn = document.getElementById('inv-bulk-print-btn');
            if (btn) btn.textContent = n ? `🖨 Print Selected (${n})` : '🖨 Print Selected';
        }

        // Kicks off the queue: prints the first selected invoice now, then the
        // afterprint handler in _invDoActualPrint chains through the rest.
        function invStartBulkPrint() {
            const ids = Array.from(document.querySelectorAll('.inv-bulk-chk:checked')).map(el => el.value);
            if (!ids.length) { invToast('Select at least one invoice first'); return; }
            invCloseBulkPrint();
            window._invBulkQueue = ids.slice(1);
            window._invBulkPrintActive = true;
            window._invBulkTotal = ids.length;
            invToast(`🖨 Printing 1 of ${ids.length}…`);
            invPrintFromHistory(ids[0]);
        }

        // ─── BULK PDF EXPORT (ZIP) ───
        // Renders each selected invoice using the app's own real invoice
        // HTML (invGenerate builds invPrintHtml — the exact same markup
        // used for actual printing, not a separate reimplementation),
        // captures it via html2canvas (genuine browser rendering of that
        // HTML, not an approximation), and bundles everything into one
        // ZIP with each PDF named by its own bill number. Deliberately
        // does NOT touch invPrint()/_invDoActualPrint() — those are what
        // trigger the real print dialog/job AND the save-to-history side
        // effect (which only fires on a genuine afterprint event) — this
        // path only ever calls invGenerate(true, true), which builds the
        // HTML and stops there, so re-exporting existing historical
        // invoices can never create a duplicate or altered record.
        async function invStartBulkPdfExport() {
            const ids = Array.from(document.querySelectorAll('.inv-bulk-chk:checked')).map(el => el.value);
            if (!ids.length) { invToast('Select at least one invoice first'); return; }

            try { await loadLib('html2canvas', 'jspdf', 'jszip'); } catch (e) {
                showCustomAlert('Could not load the PDF libraries. Check your internet and try again.');
                return;
            }

            const btn = document.getElementById('inv-bulk-pdf-btn');
            const printBtn = document.getElementById('inv-bulk-print-btn');
            const progressWrap = document.getElementById('inv-bulk-pdf-progress');
            const progressBar = document.getElementById('inv-bulk-pdf-progress-bar');
            const progressText = document.getElementById('inv-bulk-pdf-progress-text');
            btn.disabled = true; btn.style.opacity = '0.6';
            printBtn.disabled = true; printBtn.style.opacity = '0.6';
            progressWrap.style.display = 'block';

            const zip = new JSZip();
            const usedNames = {}; // guards against two invoices ending up with the same filename

            for (let i = 0; i < ids.length; i++) {
                const id = ids[i];
                progressText.textContent = `Rendering ${i + 1} of ${ids.length}…`;
                progressBar.style.width = Math.round((i / ids.length) * 100) + '%';

                try {
                    invReloadBill(id, false);
                    invGenerate(true, true);
                    const pdfBlob = await _invRenderHtmlToPdfBlob(invPrintHtml);

                    const inv = invoiceHistory.find(x => x.id === id);
                    let name = String((inv && inv.billNo) ? inv.billNo : id).replace(/[\\/:*?"<>|]/g, '-');
                    if (usedNames[name]) { usedNames[name]++; name = name + '_' + usedNames[name]; }
                    else { usedNames[name] = 1; }
                    zip.file(name + '.pdf', pdfBlob);
                } catch (e) {
                    console.error('[BulkPdfExport] failed for', id, e);
                }
            }

            progressText.textContent = 'Building ZIP…';
            progressBar.style.width = '100%';

            try {
                const content = await zip.generateAsync({ type: 'blob' });
                const url = URL.createObjectURL(content);
                const a = document.createElement('a');
                a.href = url;
                a.download = `Invoices_${new Date().toISOString().slice(0, 10)}.zip`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                progressText.textContent = `✓ Done — ${ids.length} invoice(s) exported.`;
            } catch (e) {
                console.error('[BulkPdfExport] zip build failed', e);
                showCustomAlert('Could not build the ZIP file — try again.');
                progressText.textContent = 'Failed — see console.';
            }

            btn.disabled = false; btn.style.opacity = '1';
            printBtn.disabled = false; printBtn.style.opacity = '1';
            setTimeout(() => { progressWrap.style.display = 'none'; }, 4000);
        }

        // Renders a complete invoice HTML document off-screen and returns
        // a single-page A5 PDF Blob — same page size the app actually
        // prints at (see the @page rule inside invPrintHtml itself).
        // html2canvas does the actual rendering (genuine browser layout
        // engine on the real invoice markup), jsPDF just wraps that
        // rendered image into a PDF page.
        function _invRenderHtmlToPdfBlob(htmlString) {
            return new Promise((resolve, reject) => {
                const iframe = document.createElement('iframe');
                // A5 at 96dpi ≈ 559×794px — sized to match so html2canvas
                // captures at roughly the real print proportions.
                iframe.style.cssText = 'position:fixed; left:-9999px; top:0; width:559px; height:794px; border:none;';
                document.body.appendChild(iframe);

                iframe.onload = async () => {
                    try {
                        // srcdoc's load event fires on DOM-ready, not necessarily
                        // after every image/font inside has finished painting —
                        // a short settle delay avoids capturing mid-load.
                        await new Promise(r => setTimeout(r, 200));
                        const doc = iframe.contentDocument;
                        const target = doc.querySelector('.page') || doc.body;
                        const canvas = await html2canvas(target, {
                            scale: 2, // captures at 2x resolution for sharper text than a flat 1:1 snapshot
                            useCORS: true,
                            backgroundColor: '#ffffff'
                        });
                        const imgData = canvas.toDataURL('image/jpeg', 0.95);
                        const { jsPDF } = window.jspdf;
                        const pdf = new jsPDF({ unit: 'mm', format: 'a5' });
                        const pageW = pdf.internal.pageSize.getWidth();
                        const pageH = pdf.internal.pageSize.getHeight();
                        pdf.addImage(imgData, 'JPEG', 0, 0, pageW, pageH);
                        document.body.removeChild(iframe);
                        resolve(pdf.output('blob'));
                    } catch (e) {
                        document.body.removeChild(iframe);
                        reject(e);
                    }
                };
                iframe.onerror = () => { document.body.removeChild(iframe); reject(new Error('iframe load failed')); };
                iframe.srcdoc = htmlString;
            });
        }

        function invOpenExportModal(){
            const today = new Date();
            const toStr = invFmtDate(today);
            const fe = document.getElementById('inv-rep-from'), te = document.getElementById('inv-rep-to');
            if (fe && !fe.value) fe.value = toStr;
            if (te && !te.value) te.value = toStr;
            document.getElementById('inv-export-modal').style.display = 'flex';
        }

        function invCloseExportModal(){
            document.getElementById('inv-export-modal').style.display = 'none';
        }

        async function invRunExport() {
            try { await loadLib('exceljs'); } catch (e) { invToast('Could not load the Excel library — check internet'); return; }
            const fromVal = document.getElementById('inv-rep-from').value;
            const toVal = document.getElementById('inv-rep-to').value;
            if (!fromVal || !toVal) { invToast('Pick a date range'); return; }

            const fromD = new Date(fromVal + 'T00:00:00');
            const toD = new Date(toVal + 'T23:59:59');

            let inRange = invoiceHistory.filter(inv => {
                const t = new Date(inv.timestamp);
                if (t < fromD || t > toD) return false;
                if (inv.track !== currentInvTrack) return false;
                if (inv.track === 'B' && !invTrackBUnlocked) return false;
                if (inv.draft) return false;
                return true;
            });
            if (!inRange.length) { invToast('No invoices in that range'); return; }

            // Bill-number order (same as History) — bills can be created out of timestamp order, so timestamp alone breaks the sequence
            const _bn = inv => { const m = String(inv.billNo || '').match(/(\d+)\s*$/); return m ? parseInt(m[1], 10) : NaN; };
            const sorted = [...inRange].sort((a,b) => {
                const na = _bn(a), nb = _bn(b);
                if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
                return new Date(a.timestamp) - new Date(b.timestamp);
            });
            const pct = invoiceSettings.taxRate || 0;
            const frac = pct / 100;
            // Kills floating-point noise (e.g. 14591.199999999999) before
            // it ever reaches a cell, on top of the '0.00' display format
            // below — the underlying value is actually rounded, not just
            // shown rounded.
            const r2 = n => Math.round((n || 0) * 100) / 100;

            const workbook = new ExcelJS.Workbook();
            const ws = workbook.addWorksheet('Sale Register');

            const titleRow = ws.addRow([`SALE REGISTER From:${fromD.toLocaleDateString('en-GB')} To:${toD.toLocaleDateString('en-GB')}`]);
            titleRow.getCell(1).font = { bold: true, size: 13 };
            ws.addRow([]);
            // ExcelJS stores Dates by their UTC value, so an IST invoice made before 5:30 AM would land on the previous day.
            // Rebuild the date from its LOCAL y/m/d so Excel shows the same day the POS shows.
            const _xlLocalDate = ts => { const d = new Date(ts); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); };
            const headers = ['Date','Bill No.','Name','Taxable Amount','Old Jewellery','Tax','Bill Amount','UPI','Cash','Card','State','Customer GSTIN'];
            const headerRow = ws.addRow(headers);

            const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
            const cellBorder = { top: thin, left: thin, bottom: thin, right: thin };
            headerRow.eachCell(cell => {
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A1A1A' } };
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.border = cellBorder;
            });

            // Column indices (1-based) of every money field, for number
            // formatting — Taxable, Old Jewellery, Tax, Bill, UPI, Cash, Card.
            const moneyCols = [4, 5, 6, 7, 8, 9, 10];

            let tot = { gross:0, oldJewellery:0, tax:0, bill:0, upi:0, cash:0, card:0 };
            sorted.forEach(inv => {
                const t = inv.totals || {};
                const billAmt = r2(t.rounded);
                const grossAmt = frac > 0 ? r2(billAmt / (1 + frac)) : billAmt;
                const tax = r2(billAmt - grossAmt);
                const oldJewellery = r2((inv.ogItems || []).reduce((s, i) => s + (i.value || 0), 0));
                const state = invStateDisplay(inv.state);
                const gstin = inv.custGstin || '';

                const pm = inv.paymentMethod || 'none';
                const pd = inv.paymentDetails || {};
                const receipt = inv.receipt || 0;
                let upi = 0, cash = 0, card = 0;
                if (pm === 'partial') {
                    upi = pd.upi || 0; cash = pd.cash || 0; card = pd.card || 0;
                } else if (pm === 'upi') {
                    upi = receipt;
                } else if (pm === 'cash') {
                    cash = receipt;
                } else if (pm === 'card') {
                    card = receipt;
                }
                if (inv.advance && inv.advance.byMode) { upi += inv.advance.byMode.upi || 0; cash += inv.advance.byMode.cash || 0; card += inv.advance.byMode.card || 0; }
                upi = r2(upi); cash = r2(cash); card = r2(card);

                const row = ws.addRow([
                    _xlLocalDate(inv.timestamp), inv.billNo, inv.custName || 'CASH',
                    grossAmt, oldJewellery || null, tax, billAmt,
                    upi || null, cash || null, card || null, state, gstin || null
                ]);
                row.getCell(1).numFmt = 'dd/mm/yyyy';
                moneyCols.forEach(c => { row.getCell(c).numFmt = '0.00'; });
                row.eachCell({ includeEmpty: true }, cell => { cell.border = cellBorder; });

                tot.gross += grossAmt; tot.oldJewellery += oldJewellery; tot.tax += tax; tot.bill += billAmt;
                tot.upi += upi; tot.cash += cash; tot.card += card;
            });

            const totalsRow = ws.addRow([
                'Totals', null, null,
                r2(tot.gross), r2(tot.oldJewellery), r2(tot.tax), r2(tot.bill),
                r2(tot.upi), r2(tot.cash), r2(tot.card), null, null
            ]);
            const thickTop = { style: 'double', color: { argb: 'FF1A1A1A' } };
            totalsRow.eachCell({ includeEmpty: true }, cell => {
                cell.font = { bold: true };
                cell.border = { top: thickTop, left: thin, bottom: thin, right: thin };
            });
            moneyCols.forEach(c => { totalsRow.getCell(c).numFmt = '0.00'; });

            ws.columns = [
                { width: 12 }, { width: 12 }, { width: 18 }, { width: 13 }, { width: 13 },
                { width: 9 }, { width: 11 }, { width: 9 }, { width: 9 },
                { width: 9 }, { width: 14 }, { width: 16 }
            ];

            // ===== Sheet 2: GSTR-1 =====
            // Two of GSTR-1's three retail-relevant tables — B2B (per
            // invoice, GSTIN present) and B2C Small (aggregated by Place
            // of Supply + Rate, GSTIN absent). HSN Summary (Table 12) is
            // deliberately left out — most item types have no HSN code
            // filled in yet, and a summary built from mostly-blank HSN
            // data would be actively wrong rather than just incomplete.
            // B2C Large (interstate, >₹2.5L single invoice) also isn't
            // split out — check manually if any invoice in range meets
            // that threshold. Since invoiceSettings.taxRate is one single
            // shop-wide rate (confirmed — no per-item/per-HSN rate exists
            // anywhere in this app), every invoice always lands at exactly
            // one rate, so B2B never needs multi-row splitting per invoice.
            const gstWs = workbook.addWorksheet('GSTR-1');
            const gstTitle = gstWs.addRow([`GSTR-1 From:${fromD.toLocaleDateString('en-GB')} To:${toD.toLocaleDateString('en-GB')}`]);
            gstTitle.getCell(1).font = { bold: true, size: 13 };
            gstWs.addRow([]);
            const gstNote = gstWs.addRow(['Note: HSN Summary (Table 12) not included — HSN codes are blank for most item types. B2C Large (interstate invoices over ₹2.5L) not split out separately — verify manually if applicable.']);
            gstNote.getCell(1).font = { italic: true, size: 9, color: { argb: 'FF888888' } };
            gstWs.addRow([]);

            const gstHeaderStyle = (cell) => {
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A1A1A' } };
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.border = cellBorder;
            };

            // --- B2B: registered customers, one row per invoice ---
            const b2bSectionTitle = gstWs.addRow(['B2B Invoices (registered customers)']);
            b2bSectionTitle.getCell(1).font = { bold: true, size: 12 };
            const b2bHeaderRow = gstWs.addRow(['GSTIN/UIN of Recipient','Receiver Name','Invoice Number','Invoice Date','Invoice Value','Place Of Supply','Reverse Charge','Applicable % of Tax Rate','Invoice Type','Rate','Taxable Value','Cess Amount']);
            b2bHeaderRow.eachCell(gstHeaderStyle);

            const b2bInvoices = sorted.filter(inv => inv.custGstin);
            b2bInvoices.forEach(inv => {
                const t = inv.totals || {};
                const billAmt = r2(t.rounded);
                const taxableVal = frac > 0 ? r2(billAmt / (1 + frac)) : billAmt;
                const row = gstWs.addRow([
                    inv.custGstin, inv.custName || '', inv.billNo, _xlLocalDate(inv.timestamp),
                    billAmt, _gstPlaceOfSupply(inv.state), 'N', '', 'Regular', pct, taxableVal, 0
                ]);
                row.getCell(4).numFmt = 'dd/mm/yyyy';
                row.getCell(5).numFmt = '0.00';
                row.getCell(11).numFmt = '0.00';
                row.eachCell({ includeEmpty: true }, cell => { cell.border = cellBorder; });
            });
            if (!b2bInvoices.length) {
                gstWs.addRow(['No B2B invoices in this range.']).getCell(1).font = { italic: true, color: { argb: 'FF888888' } };
            }
            gstWs.addRow([]);

            // --- B2C Small: unregistered customers, aggregated by Place of Supply + Rate ---
            const b2csSectionTitle = gstWs.addRow(['B2C (Small) — Aggregated by State & Rate']);
            b2csSectionTitle.getCell(1).font = { bold: true, size: 12 };
            const b2csHeaderRow = gstWs.addRow(['Type','Place Of Supply','Applicable % of Tax Rate','Rate','Taxable Value','Cess Amount']);
            b2csHeaderRow.eachCell(gstHeaderStyle);

            const b2cInvoices = sorted.filter(inv => !inv.custGstin);
            const b2csBuckets = {};
            b2cInvoices.forEach(inv => {
                const t = inv.totals || {};
                const billAmt = r2(t.rounded);
                const taxableVal = frac > 0 ? r2(billAmt / (1 + frac)) : billAmt;
                const place = _gstPlaceOfSupply(inv.state);
                const key = place + '|' + pct;
                if (!b2csBuckets[key]) b2csBuckets[key] = { place, rate: pct, taxable: 0 };
                b2csBuckets[key].taxable += taxableVal;
            });
            const bucketKeys = Object.keys(b2csBuckets);
            if (!bucketKeys.length) {
                gstWs.addRow(['No B2C invoices in this range.']).getCell(1).font = { italic: true, color: { argb: 'FF888888' } };
            } else {
                bucketKeys.forEach(key => {
                    const b = b2csBuckets[key];
                    const row = gstWs.addRow(['OE', b.place, '', b.rate, r2(b.taxable), 0]);
                    row.getCell(5).numFmt = '0.00';
                    row.eachCell({ includeEmpty: true }, cell => { cell.border = cellBorder; });
                });
            }

            gstWs.columns = [
                { width: 20 }, { width: 20 }, { width: 14 }, { width: 12 }, { width: 13 },
                { width: 16 }, { width: 10 }, { width: 12 }, { width: 12 }, { width: 8 },
                { width: 13 }, { width: 10 }
            ];

            const fname = `Suhag_Invoices_${fromVal}_to_${toVal}.xlsx`;
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/octet-stream' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = fname;
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
            URL.revokeObjectURL(url);

            invToast(`✅ Exported ${sorted.length} invoice(s)`);
        }

        function renderDeviceAccessSection() {
            const listEl  = document.getElementById('device-access-list');
            const countEl = document.getElementById('device-access-count');
            const limitInput = document.getElementById('device-limit-input');
            if (!listEl) return;
            listEl.innerHTML = '<p style="text-align:center;color:#888;">Loading…</p>';
            if (countEl) countEl.textContent = '';

            if (!window.firebaseDB || !window.dbGet) {
                listEl.innerHTML = '<p style="text-align:center;color:#888;">Offline — connect to manage devices.</p>';
                return;
            }

            Promise.all([
                window.dbGet(window.dbRef(window.firebaseDB, 'jewelryData/config/deviceLimit')),
                window.dbGet(window.dbRef(window.firebaseDB, 'jewelryData/config/devices'))
            ]).then(([limitSnap, devicesSnap]) => {
                const limit = limitSnap.exists() ? (Number(limitSnap.val()) || DEFAULT_DEVICE_LIMIT) : DEFAULT_DEVICE_LIMIT;
                const devices = devicesSnap.val() || {};
                const myId = getDeviceId();
                if (limitInput) limitInput.value = limit;

                const entries = Object.entries(devices).sort((a, b) => (b[1].lastSeen || 0) - (a[1].lastSeen || 0));
                if (countEl) countEl.textContent = entries.length + ' / ' + limit + ' devices used';

                if (entries.length === 0) {
                    listEl.innerHTML = '<p style="text-align:center;color:#888;">No devices registered yet.</p>';
                    return;
                }

                listEl.innerHTML = entries.map(([id, d]) => {
                    const isMe = id === myId;
                    const last = d.lastSeen ? new Date(d.lastSeen).toLocaleString() : '—';
                    const nick = d.nick || d.label || 'Unknown Device';
                    // Per-device profile pill
                    const devProfId = d.profileId || null;
                    const devProf = (window.makingProfiles || []).find(p => p.id === devProfId);
                    const profLabel = devProf ? devProf.name : 'Default';
                    return '' +
                        '<div style="background:#F7F7F5; border:1px solid var(--border); border-radius:12px; padding:12px 14px;">' +
                            // Row 1: name + remove
                            '<div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">' +
                                '<div style="flex:1; min-width:0;">' +
                                    '<div style="font-weight:700; font-size:14px; color:var(--text); display:flex; align-items:center; gap:6px; flex-wrap:wrap;">' +
                                        escHtml(nick) +
                                        (isMe ? '<span style="color:#4CAF50; font-size:12px;">(This device)</span>' : '') +
                                        '<button onclick="renameDevice(\'' + id + '\',\'' + escHtml(nick).replace(/'/g,"\\'") + '\')" style="background:none; border:none; padding:0; cursor:pointer; font-size:13px; color:#aaa; box-shadow:none; margin:0; min-width:0; width:auto;">✏️</button>' +
                                    '</div>' +
                                    '<div style="font-size:12px; color:#888; margin-top:2px;">Last used: ' + escHtml(last) + '</div>' +
                                '</div>' +
                                '<button onclick="removeRegisteredDevice(\'' + id + '\')" style="background:#f44336; color:white; padding:8px 12px; font-size:13px; flex-shrink:0;">Remove</button>' +
                            '</div>' +
                            // Row 2: profile pill
                            '<div style="margin-top:8px;">' +
                                '<button onclick="changeDeviceProfile(\'' + id + '\')" style="background:#E3F2FD; color:#1565C0; border:1px solid #90CAF9; border-radius:20px; padding:4px 12px; font-size:12px; font-weight:600; cursor:pointer; box-shadow:none; margin:0; width:auto;">⚙ ' + escHtml(profLabel) + '</button>' +
                            '</div>' +
                        '</div>';
                }).join('');
            }).catch(err => {
                console.error('[DeviceAccess] load failed', err);
                listEl.innerHTML = '<p style="text-align:center;color:#888;">Failed to load devices.</p>';
            });
        }

        function saveDeviceLimit() {
            if (!checkPin()) return;
            const input = document.getElementById('device-limit-input');
            const val = Math.max(1, Math.min(50, parseInt(input.value, 10) || DEFAULT_DEVICE_LIMIT));
            input.value = val;
            window.dbSafeUpdate({ 'jewelryData/config/deviceLimit': val })
                .then(() => { showCustomAlert('Device limit updated to ' + val + '.'); renderDeviceAccessSection(); })
                .catch(() => showCustomAlert('Failed to update — check your connection.'));
        }

        function removeRegisteredDevice(id) {
            if (!checkPin()) return;
            showCustomConfirm('Remove this device? It will need to reconnect next time, and will count against the device limit again.', 'Remove Device', () => {
                const update = {};
                update['jewelryData/config/devices/' + id] = null;
                window.dbSafeUpdate(update)
                    .then(() => { showCustomAlert('Device removed.'); renderDeviceAccessSection(); })
                    .catch(() => showCustomAlert('Failed to remove — check your connection.'));
            });
        }

        function renameDevice(id, currentNick) {
            const newName = prompt('Enter a name for this device:', currentNick);
            if (!newName || !newName.trim()) return;
            const upd = {};
            upd['jewelryData/config/devices/' + id + '/nick'] = newName.trim();
            window.dbSafeUpdate(upd)
                .then(() => renderDeviceAccessSection())
                .catch(() => showCustomAlert('Failed to rename — check your connection.'));
        }

        function changeDeviceProfile(deviceId) {
            const profiles = window.makingProfiles || [];
            if (!profiles.length) { showCustomAlert('No profiles found.'); return; }
            const sheet = document.createElement('div');
            sheet.setAttribute('data-devsheet','1');
            sheet.style.cssText = 'position:fixed;inset:0;z-index:3000;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,0.45);';
            const inner = document.createElement('div');
            inner.style.cssText = 'background:#fff;border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:20px 16px 32px;max-height:70vh;overflow-y:auto;';
            const rows = profiles.map(function(p) {
                return '<button onclick="applyDeviceProfile(\'' + deviceId + '\',\'' + p.id + '\')" style="display:block;width:100%;text-align:left;background:#F7F7F5;border:1.5px solid #A5D6A7;border-radius:10px;padding:11px 14px;margin-bottom:8px;font-size:14px;font-weight:600;color:#1a1a1a;cursor:pointer;box-shadow:none;">' +
                    escHtml(p.name) + (p.id === 'default' ? ' <span style=\"font-size:11px;color:#888;\">(Default)</span>' : '') +
                '</button>';
            }).join('');
            inner.innerHTML = '<div style="font-size:16px;font-weight:700;margin-bottom:14px;color:#1a1a1a;">Select Profile for Device</div>' +
                rows +
                '<button onclick="document.querySelectorAll(\x27[data-devsheet]\x27).forEach(function(e){e.remove()})" style="display:block;width:100%;background:#eee;color:#555;margin-top:4px;border-radius:10px;padding:11px;font-size:14px;cursor:pointer;border:none;box-shadow:none;">✕ Cancel</button>';
            sheet.appendChild(inner);
            sheet.onclick = function(e){ if(e.target===sheet){ document.querySelectorAll('[data-devsheet]').forEach(function(el){el.remove()}); } };
            document.body.appendChild(sheet);
        }

        function applyDeviceProfile(deviceId, profileId) {
            document.querySelectorAll('[data-devsheet]').forEach(el => el.remove());
            const upd = {};
            upd['jewelryData/config/devices/' + deviceId + '/profileId'] = profileId;
            // Timestamp so the device listener knows this remote change is authoritative
            upd['jewelryData/config/devices/' + deviceId + '/profileUpdatedAt'] = Date.now();
            window.dbSafeUpdate(upd)
                .then(() => renderDeviceAccessSection())
                .catch(() => showCustomAlert('Failed to update — check your connection.'));
        }

window.loadExcel = loadExcel;
window.invRunExport = invRunExport;
window.renameDevice = renameDevice;
window.changeDeviceProfile = changeDeviceProfile;
window.applyDeviceProfile = applyDeviceProfile;
