import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Mail, ArrowLeft, CheckCircle2, AlertCircle } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { authApi } from '../lib/api';

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [emailConfigured, setEmailConfigured] = useState(true);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const res = await authApi.forgotPassword(email);
      if (res && res.emailConfigured === false) setEmailConfigured(false);
    } catch {
      // The endpoint always returns the same generic result. Even on a network
      // hiccup we show the same confirmation so we never hint at which
      // addresses have accounts.
    } finally {
      setIsLoading(false);
      setSent(true);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-primary rounded-2xl ring-1 ring-[#c9a96e]/40 mb-4">
            <Building2 className="h-7 w-7 text-[#c9ddd2]" />
          </div>
          <h1 className="font-display text-[26px] font-medium text-ink">MH Dunn Property</h1>
          <p className="text-muted mt-1 text-sm">Property Management</p>
        </div>

        <div className="bg-surface rounded-2xl border border-line shadow-[0_1px_2px_rgba(40,30,10,0.05),0_14px_30px_-18px_rgba(40,30,10,0.3)] p-8">
          {sent ? (
            <div className="text-center space-y-4">
              {emailConfigured ? (
                <>
                  <div className="inline-flex items-center justify-center w-12 h-12 bg-positive-soft rounded-full">
                    <CheckCircle2 className="h-6 w-6 text-positive" />
                  </div>
                  <h2 className="text-lg font-semibold text-ink">Check your inbox</h2>
                  <p className="text-sm text-muted leading-relaxed">
                    If <span className="text-ink font-medium">{email}</span> is linked to an active account,
                    you will receive an email with a link to reset your password. The link is valid for one hour.
                  </p>
                  <div className="text-left bg-canvas rounded-xl p-4 space-y-2 mt-2">
                    <p className="text-xs text-muted"><span className="font-medium text-ink">No email after a few minutes?</span></p>
                    <ul className="text-xs text-muted space-y-1 list-disc list-inside">
                      <li>Check your spam or junk folder</li>
                      <li>Make sure you entered the email address you used to sign up</li>
                      <li>Try again, or contact your property manager for help</li>
                    </ul>
                  </div>
                </>
              ) : (
                <>
                  <div className="inline-flex items-center justify-center w-12 h-12 bg-warning-soft rounded-full">
                    <AlertCircle className="h-6 w-6 text-warning" />
                  </div>
                  <h2 className="text-lg font-semibold text-ink">Email reset is not available yet</h2>
                  <p className="text-sm text-muted leading-relaxed">
                    Password reset by email is not set up for this account. Please contact your property
                    manager directly. They can set a new password for you from the Team page.
                  </p>
                </>
              )}
              <Link to="/login" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary-hover">
                <ArrowLeft className="h-4 w-4" />
                Back to sign in
              </Link>
            </div>
          ) : (
            <>
              <div className="flex items-stretch gap-3 mb-3">
                <span className="w-1 rounded-full flex-shrink-0" style={{ background: 'linear-gradient(180deg,#e8cf9a,#c2a05e)' }} />
                <div>
                  <p className="text-[11px] uppercase tracking-[0.1em] font-medium" style={{ color: '#97671c' }}>Account access</p>
                  <h2 className="font-display text-xl font-semibold text-ink leading-tight">Reset your password</h2>
                </div>
              </div>
              <p className="text-sm text-muted mb-6">
                Enter the email you sign in with and we'll send you a link to choose a new password.
              </p>

              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="block text-sm font-medium text-ink mb-2">Email Address</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-faint" />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 focus:border-primary/40"
                      placeholder="you@example.com"
                      required
                    />
                  </div>
                </div>

                <Button type="submit" className="w-full py-3" disabled={isLoading}>
                  {isLoading ? 'Sending...' : 'Send reset link'}
                </Button>
              </form>

              <div className="mt-6 pt-6 border-t border-line text-center">
                <Link to="/login" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary-hover">
                  <ArrowLeft className="h-4 w-4" />
                  Back to sign in
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
