/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
// oxlint-disable-next-line no-restricted-imports -- The agent entry route is exempt from auth-context binding; its sealed form nonce is the freshness check.
import { Form } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Link } from '@/components/link';
import { routes } from '@/route-paths';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { resolveShopperAgentConfig } from '@/components/cimulate/cimulate.utils';
import { buildConversationStorageKeys } from '@/components/cimulate/cimulate-conversation';
import { TurnstileWidget } from '@/components/security/turnstile-widget';
import { getBrowserTurnstileSiteKey, getTurnstileMode, isTurnstileEnabled } from '@/lib/turnstile/utils';

export type AgentEntryFormProps = {
    loginId: string;
    nonce: string;
    action: string;
    mode: 'start' | 'renew';
    pending: boolean;
    failed: boolean;
    expired?: boolean;
    returnUrl: string;
    error?: 'invalid_login' | 'verification_failed';
    canEnd?: boolean;
};

export default function AgentEntryForm({
    loginId,
    nonce,
    action,
    mode,
    pending,
    failed,
    expired = false,
    returnUrl,
    error,
    canEnd = false,
}: AgentEntryFormProps) {
    const { t } = useTranslation('login');
    const config = useConfig();
    const popup = useRef<Window | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const challengeConfigured =
        mode === 'start' &&
        !pending &&
        Boolean(config.features.trustedAgent?.turnstile.enabled) &&
        isTurnstileEnabled(config);
    // The site key comes from the browser host, so it resolves after hydration to keep the server markup identical.
    const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [turnstileBypassed, setTurnstileBypassed] = useState(false);
    const [turnstileExhausted, setTurnstileExhausted] = useState(false);
    const [popupVerificationFailed, setPopupVerificationFailed] = useState(false);
    const [turnstileWidgetKey, setTurnstileWidgetKey] = useState(0);
    const turnstileResetRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        setTurnstileSiteKey(challengeConfigured ? getBrowserTurnstileSiteKey(config) : null);
    }, [challengeConfigured, config]);
    const challengePending = Boolean(turnstileSiteKey) && !turnstileToken && !turnstileBypassed;
    let errorMessageKey:
        | 'verificationFailed'
        | 'trustedAgent.challengeFailed'
        | 'trustedAgent.invalidLogin'
        | 'trustedAgent.failed'
        | 'trustedAgent.expired'
        | null = null;
    if (turnstileExhausted) errorMessageKey = 'trustedAgent.challengeFailed';
    else if (error === 'verification_failed' || popupVerificationFailed) errorMessageKey = 'verificationFailed';
    else if (error === 'invalid_login') errorMessageKey = 'trustedAgent.invalidLogin';
    else if (failed) errorMessageKey = 'trustedAgent.failed';
    else if (expired) errorMessageKey = 'trustedAgent.expired';
    // A failed attempt rotates the server-side form context, so this page's nonce is dead.
    // Reloading yields a fresh nonce and challenge, and `failed` shows the error.
    const reloadAfterFailure = useCallback(
        (reason: 'authorization_failed' | 'form_expired' = 'authorization_failed') => {
            const retry = new URL(action, window.location.origin);
            retry.searchParams.set('error', reason);
            retry.searchParams.set('returnUrl', returnUrl);
            window.location.assign(retry.toString());
        },
        [action, returnUrl]
    );
    useEffect(() => {
        const onComplete = (event: MessageEvent) => {
            if (
                event.origin !== window.location.origin ||
                event.source !== popup.current ||
                event.data?.type !== 'TAOB_AUTH_COMPLETE' ||
                event.data?.correlation !== nonce
            )
                return;
            popup.current?.close();
            popup.current = null;
            // A rejected challenge changes no server state, so this page's nonce still works and the agent can retry in place.
            if (event.data.status === 'verification_failed') {
                setPopupVerificationFailed(true);
                setSubmitting(false);
            } else if (event.data.status === 'success') window.location.assign(returnUrl);
            else if (event.data.status === 'expired') reloadAfterFailure('form_expired');
            else reloadAfterFailure();
        };
        window.addEventListener('message', onComplete);
        return () => window.removeEventListener('message', onComplete);
    }, [nonce, returnUrl, reloadAfterFailure]);
    useEffect(() => {
        if (!submitting || !popup.current) return;
        const timer = window.setInterval(() => {
            if (popup.current?.closed) {
                popup.current = null;
                reloadAfterFailure();
            }
        }, 500);
        return () => window.clearInterval(timer);
    }, [submitting, reloadAfterFailure]);

    // The widget stops retrying once exhausted, so Try again (or refocusing the login) mounts a fresh one instead of forcing a reload.
    const retryChallengeAfterExhaustion = () => {
        if (!turnstileExhausted) return;
        setTurnstileExhausted(false);
        setTurnstileToken(null);
        setTurnstileBypassed(false);
        setTurnstileWidgetKey((key) => key + 1);
    };

    const onSubmit = (event: FormEvent<HTMLFormElement>) => {
        if (submitting) {
            event.preventDefault();
            return;
        }
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        if (!(submitter instanceof HTMLButtonElement) || submitter.value !== 'renew') {
            const agent = resolveShopperAgentConfig(config);
            if (agent?.salesforceOrgId && agent.esDeveloperName) {
                const keys = buildConversationStorageKeys(agent.salesforceOrgId, agent.esDeveloperName);
                for (const store of [() => window.localStorage, () => window.sessionStorage]) {
                    try {
                        for (const key of Object.values(keys)) store().removeItem(key);
                    } catch {
                        /* Storage can be unavailable in private browsers. */
                    }
                }
            }
        }
        const wantsPopup = submitter instanceof HTMLButtonElement && submitter.value !== 'end';
        const form = event.currentTarget;
        const popupInput = form.elements.namedItem('popup');
        if (wantsPopup) popup.current = window.open('about:blank', `taob-${nonce}`, 'popup,width=800,height=800');
        const usesPopup = wantsPopup && Boolean(popup.current);
        if (popupInput instanceof HTMLInputElement) popupInput.value = usesPopup ? 'true' : 'false';
        form.target = usesPopup ? `taob-${nonce}` : '_self';
        // Disabling the buttons inside the submit event drops the submitter's `intent` from the form data.
        // A token verifies only once, so a retry after a failed popup needs a fresh challenge.
        window.setTimeout(() => {
            setPopupVerificationFailed(false);
            setSubmitting(true);
            setTurnstileToken(null);
            turnstileResetRef.current?.();
        }, 0);
    };

    return (
        <div className="mx-auto max-w-lg px-4 py-12">
            <Card>
                <CardHeader>
                    <CardTitle>
                        <h1 className="text-2xl font-semibold">{t('trustedAgent.title')}</h1>
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    <p className="mb-6 text-muted-foreground">
                        {t(
                            pending
                                ? 'trustedAgent.pending'
                                : mode === 'renew'
                                  ? 'trustedAgent.recovery'
                                  : 'trustedAgent.description'
                        )}
                    </p>
                    {errorMessageKey && (
                        <p role="alert" className="mb-4 text-destructive">
                            {t(errorMessageKey)}
                        </p>
                    )}
                    <Form method="post" action={action} reloadDocument onSubmit={onSubmit} className="space-y-4">
                        <input type="hidden" name="nonce" value={nonce} />
                        <input type="hidden" name="popup" defaultValue="false" />
                        {turnstileToken && <input type="hidden" name="turnstileToken" value={turnstileToken} />}
                        <div className="space-y-2">
                            <label htmlFor="agent-login-id" className="text-sm font-medium">
                                {t('trustedAgent.loginLabel')}
                            </label>
                            <Input
                                id="agent-login-id"
                                name="loginId"
                                defaultValue={loginId}
                                type="text"
                                placeholder={t('trustedAgent.loginPlaceholder')}
                                className="read-only:cursor-not-allowed read-only:bg-muted"
                                aria-describedby={mode === 'renew' ? 'agent-login-id-hint' : undefined}
                                autoComplete="off"
                                maxLength={512}
                                required={!pending}
                                readOnly={mode === 'renew' || pending}
                                onFocus={retryChallengeAfterExhaustion}
                            />
                            {mode === 'renew' && (
                                <p id="agent-login-id-hint" className="text-sm text-muted-foreground">
                                    {t('trustedAgent.renewHint')}
                                </p>
                            )}
                        </div>
                        {turnstileExhausted && (
                            <Button className="w-full" type="button" onClick={retryChallengeAfterExhaustion}>
                                {t('trustedAgent.tryAgain')}
                            </Button>
                        )}
                        {!pending && !turnstileExhausted && (
                            <Button
                                className="w-full"
                                type="submit"
                                name="intent"
                                value={mode}
                                disabled={submitting || challengePending}>
                                {t(submitting ? 'trustedAgent.authorizing' : 'trustedAgent.continue')}
                            </Button>
                        )}
                        {turnstileSiteKey && (
                            <TurnstileWidget
                                key={turnstileWidgetKey}
                                siteKey={turnstileSiteKey}
                                mode={getTurnstileMode(config)}
                                onSuccess={setTurnstileToken}
                                onError={() => setTurnstileToken(null)}
                                onExpire={() => setTurnstileToken(null)}
                                onBypass={() => setTurnstileBypassed(true)}
                                onRetryExhausted={() => setTurnstileExhausted(true)}
                                resetRef={turnstileResetRef}
                            />
                        )}
                        {(canEnd || pending || mode === 'renew') && (
                            <Button
                                variant="outline"
                                className="w-full"
                                type="submit"
                                name="intent"
                                value="end"
                                formNoValidate>
                                {t('trustedAgent.end')}
                            </Button>
                        )}
                    </Form>
                    {mode === 'renew' && (
                        <Link
                            to={`${routes.agentLogin}?mode=switch`}
                            className="mt-4 block text-sm underline"
                            reloadDocument>
                            {t('trustedAgent.switch')}
                        </Link>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
