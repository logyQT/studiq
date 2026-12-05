export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // A bad MAIL_DRIVER / SMTP setting must stop the server at boot (#604), not surface later as
    // invitations that silently never arrive. Runs before the telemetry opt-out below.
    const { getMailer } = await import('@studiq/server/lib/mailer');
    getMailer();

    // The same rule for payments (#662): a bad PAYMENT_DRIVER or missing
    // Stripe setting must crash at boot, not on the first checkout. Production
    // always runs Stripe; `mock` is rejected there with no override.
    const { getPaymentGateway } =
      await import('@studiq/server/lib/payment/payment-gateway.factory');
    const gateway = getPaymentGateway();
    // Readiness line for operators: provider + mode only, never key material.
    // Emitted after the log pipeline is active when telemetry is on.
    const logReady = async () => {
      const { log } = await import('@studiq/server/lib/log');
      log('payment.gateway_ready', { provider: gateway.driver, livemode: gateway.livemode });
    };

    if (process.env.OTEL_SDK_DISABLED === 'true') {
      await logReady();
      return;
    }

    const { registerTelemetry } = await import('@/lib/telemetry');
    await registerTelemetry();
    await logReady();
  }
}
