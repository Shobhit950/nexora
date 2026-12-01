import { WebhookError } from './webhook-error';

export const webhookDeliveryRetentionSeconds = 24 * 60 * 60;

export type WebhookDeliveryReservation = {
  webhookId: string;
  deliveryId: string;
  nowSeconds: number;
  expiresAt: number;
};

export interface WebhookDeliveryStore {
  /** Atomically claim (webhookId, deliveryId) for the interval [nowSeconds, expiresAt). */
  claim(delivery: WebhookDeliveryReservation): Promise<'claimed' | 'duplicate'>;
}

/** Offline fixture. The check and insert run in one synchronous turn in this process. */
export class InMemoryWebhookDeliveryStore implements WebhookDeliveryStore {
  private readonly expirations = new Map<string, number>();

  async claim({ webhookId, deliveryId, nowSeconds, expiresAt }: WebhookDeliveryReservation): Promise<'claimed' | 'duplicate'> {
    const key = webhookId + ':' + deliveryId;
    if ((this.expirations.get(key) ?? 0) > nowSeconds) return 'duplicate';
    if (this.expirations.size >= 10_000) {
      for (const [id, expiry] of this.expirations) {
        if (expiry <= nowSeconds) this.expirations.delete(id);
      }
      if (this.expirations.size >= 10_000) throw new WebhookError('DELIVERY_STORE_UNAVAILABLE');
    }
    this.expirations.set(key, expiresAt);
    return 'claimed';
  }
}
