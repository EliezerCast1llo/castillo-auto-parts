import { isDemoMode } from "@/lib/site-mode";
import type { Metadata } from "next";
import { Barlow_Condensed, Outfit } from "next/font/google";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { CookieConsentSlot } from "@/components/consent/cookie-consent-slot";
import { GoogleAdsTag } from "@/components/analytics/google-ads-tag";
import { ToastProvider } from "@/components/ui/toast";
import { defaultLocale, isPublishedLocale, locales, type Locale } from "@/lib/i18n/config";
import { loadMessages, pickClientMessages } from "@/lib/i18n/messages";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site";
import "../../globals.css";

// Solo se usan los pesos 800 y 900 de la fuente display en el storefront.
// Cada peso estático extra añade una descarga que compite con la imagen LCP.
const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["800", "900"],
  variable: "--font-display",
});

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-sans",
});

/** Etiquetas OpenGraph por idioma. */
const OG_LOCALES: Record<Locale, string> = {
  es: "es_SV",
  en: "en_US",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale: requestedLocale } = await params;
  const locale = hasLocale(locales, requestedLocale) ? requestedLocale : defaultLocale;
  const indexable = !isDemoMode() && isPublishedLocale(locale);
  const t = await getTranslations({ locale, namespace: "Common" });

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: `${t("homeMetadataTitle")} | ${SITE_NAME}`,
      template: `%s | ${SITE_NAME}`,
    },
    description: SITE_DESCRIPTION,
    openGraph: {
      type: "website",
      locale: OG_LOCALES[locale],
      alternateLocale: locales.filter((item) => item !== locale).map((item) => OG_LOCALES[item]),
      url: `${SITE_URL}/${locale}`,
      siteName: SITE_NAME,
      title: SITE_NAME,
      description: SITE_DESCRIPTION,
    },
    twitter: {
      card: "summary_large_image",
      title: SITE_NAME,
      description: SITE_DESCRIPTION,
    },
    // Un idioma sin copy propio se sirve pero no se ofrece a los buscadores:
    // indexarlo publicaria el texto en español bajo otro `lang`.
    robots: {
      index: indexable,
      follow: true,
      googleBot: { index: indexable, follow: true },
    },
  };
}

/**
 * Root layout del storefront. El panel `/admin` tiene el suyo en `(admin)`.
 *
 * A propósito **no** llama `notFound()` para validar el locale: hacerlo desde
 * un root layout hace que Next sirva el shell `__next_error__`, sin `lang` y
 * sin hoja de estilos. El middleware garantiza que solo lleguen locales
 * válidos; acá alcanza con un fallback defensivo para el atributo `lang`.
 */
export default async function StorefrontLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale: requestedLocale } = await params;
  const locale = hasLocale(locales, requestedLocale) ? requestedLocale : defaultLocale;

  setRequestLocale(locale);

  const messages = loadMessages(locale);
  const t = await getTranslations({ locale, namespace: "Common" });

  return (
    <html lang={locale}>
      <body className={`${barlowCondensed.variable} ${outfit.variable} font-sans antialiased`}>
        <NextIntlClientProvider locale={locale} messages={pickClientMessages(messages)}>
          {isDemoMode() ? <p data-testid="demo-banner" className="border-b border-ca-gold-500 bg-ca-navy-950 px-4 py-3 text-center text-sm font-semibold text-white">{t("demoBanner")}</p> : null}
          <ToastProvider>{children}</ToastProvider>
          <CookieConsentSlot />
        </NextIntlClientProvider>
        <GoogleAdsTag />
      </body>
    </html>
  );
}
