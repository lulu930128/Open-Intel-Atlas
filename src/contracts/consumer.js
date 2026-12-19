export const CONSUMER_CONTRACT_VERSION = "1.2";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export class CapabilityError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "CapabilityError";
    this.status = status;
    this.code = code;
  }
}
