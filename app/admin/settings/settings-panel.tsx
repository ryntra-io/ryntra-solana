"use client";

import Link from "next/link";

import { InfoControl } from "@/app/shell/info-control";

import styles from "../admin.module.css";

export function SettingsPanel() {
  return (
    <div>
      <div className={styles.cardHead}>
        <h1 className={styles.pageTitle}>Налаштування</h1>
        <InfoControl label="Що тут вирішено">
          <p>
            Сповіщення користувачів живуть у боті /settings. Кампанія x_* і
            реферал ref_* — різні речі і ніколи не змішуються.
          </p>
        </InfoControl>
      </div>
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>Сповіщення</h2>
        <p className={styles.pageLead}>
          product_updates можна вимкнути. service_security вимкнути не можна.
          Поки рядок не збережено, розсилка продукту лишається дозволеною.
        </p>
      </section>
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>Вхід</h2>
        <p className={styles.pageLead}>
          Оператор входить своїм гаманцем, з Ledger теж: <Link href="/admin/login">/admin/login</Link>.
        </p>
      </section>
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>Атрибуція</h2>
        <p className={styles.pageLead}>
          x_v1_* — кампанія. ref_* — спадковий реферал, без винагороди й без
          доступу. Це не одна метрика.
        </p>
      </section>
    </div>
  );
}
