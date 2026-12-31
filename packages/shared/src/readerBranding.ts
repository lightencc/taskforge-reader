export const READER_APP_ID = "com.taskforge.reader";
export const READER_SCHEME = "taskforge-reader";
export const READER_DEV_SCHEME = "taskforge-reader-dev";
export const READER_REPOSITORY = "lightencc/taskforge-reader";

export function readerScheme(development: boolean): string {
  return development ? READER_DEV_SCHEME : READER_SCHEME;
}
