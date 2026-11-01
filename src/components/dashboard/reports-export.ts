import { historyCsv, type AnalysisRecord } from '@/lib/analysis-history';

/**
 * Download CSV text as a UTF-8 file with a byte-order mark so spreadsheet applications
 * detect the encoding. Returns false when the browser cannot create the download.
 */
export function downloadCsv(
  text: string,
  filename: string,
  environment: Pick<
    typeof globalThis,
    'URL' | 'document' | 'setTimeout'
  > = globalThis
) {
  try {
    const url = environment.URL.createObjectURL(
      new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8;' })
    );
    const anchor = environment.document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    environment.setTimeout(() => environment.URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/** Download saved reports as CSV; see downloadCsv. */
export function downloadReportsCsv(
  records: AnalysisRecord[],
  filename: string,
  environment?: Parameters<typeof downloadCsv>[2]
) {
  return downloadCsv(historyCsv(records), filename, environment);
}
