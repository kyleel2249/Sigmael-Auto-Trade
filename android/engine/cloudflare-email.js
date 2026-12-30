// Email alerts are sent by the Worker only; the phone engine must never claim to send one.
export class EmailMessage {
  constructor() { throw new Error("Email is not available in the on-phone engine."); }
}
