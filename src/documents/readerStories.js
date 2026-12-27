export function taipeiDay(at) {
  return new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10);
}
