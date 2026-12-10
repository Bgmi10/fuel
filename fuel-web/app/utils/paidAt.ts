// "YYYY-MM-DDTHH:mm" in the browser's local time, for <input type="datetime-local">
export const toDateTimeLocal = (date: Date) =>
    new Date(date.getTime() - date.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  
  // Server-side: returns null if invalid or in the future
  export const parsePaidAt = (value?: string) => {
    if (!value) return new Date();
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 60000) {
      return null;
    }
    return date;
  };