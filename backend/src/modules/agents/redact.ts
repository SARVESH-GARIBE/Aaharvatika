/**
 * Addresses and long numbers are of no use for choosing a function, so they are neither stored nor sent to the model.
 * A date (2027-01-15) and a sum of money (₹150000, 150000 rs) are not phone numbers and stay.
 */
export const redact = (text: string): string =>
  text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/\+?\p{Nd}(?:[\s-]?\p{Nd}){5,}/gu, (found, at: number) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(found)) return found;
      const money = /(?:₹|\brs\.?|\binr)\s*$/i.test(text.slice(Math.max(0, at - 6), at)) || /^\s*(?:rs\b|rupees\b|\/-)/i.test(text.slice(at + found.length));
      return money && /^\d{6,8}$/.test(found) ? found : "[number]";
    });
