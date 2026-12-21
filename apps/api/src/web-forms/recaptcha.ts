/** Checks a reCAPTCHA answer (Google reCAPTCHA v2 or v3 "siteverify"). Behind an interface so tests never call the network. */
export interface CaptchaVerifier {
  /** Whether a secret is set up: when not, the form skips the check and the builder says so. */
  configured(): boolean;
  verify(token: string, remoteIp?: string): Promise<boolean>;
}

export const CAPTCHA_VERIFIER = 'CAPTCHA_VERIFIER';

export class GoogleCaptchaVerifier implements CaptchaVerifier {
  private secret = () => process.env.RECAPTCHA_SECRET?.trim() || '';
  configured() {
    return !!this.secret();
  }
  async verify(token: string, remoteIp?: string) {
    if (!this.secret() || !token) return false;
    try {
      const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: this.secret(), response: token, ...(remoteIp ? { remoteip: remoteIp } : {}) }),
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { success?: boolean; score?: number };
      // v3 answers with a score; 0.5 is Google's own suggested cut-off.
      return data.success === true && (data.score === undefined || data.score >= 0.5);
    } catch {
      return false;
    }
  }
}

/** For tests: says yes only to the token "pass", and can pretend no secret is set. */
export class TestCaptchaVerifier implements CaptchaVerifier {
  constructor(private isConfigured = true) {}
  configured() {
    return this.isConfigured;
  }
  async verify(token: string) {
    return token === 'pass';
  }
}
