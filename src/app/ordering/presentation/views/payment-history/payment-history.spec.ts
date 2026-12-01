import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Observable, Subject, of } from 'rxjs';
import { TranslateModule } from '@ngx-translate/core';
import { IamStore } from '../../../../iam/application/iam.store';
import { OrderingApi, Payment } from '../../../infrastructure/ordering-api';
import { PaymentHistory } from './payment-history';

/** Pago de la empresa 4 (la del comprador falso) con los datos mínimos que usa la vista. */
const payment = (id: number, status: string, paidAt: string | null = null): Payment => ({ id, orderId: id * 10, companyId: 4, amount: 100, status, paymentMethod: 'CASH', transactionReference: null, paidAt });
const olderCompleted = payment(1, 'COMPLETED', '2026-10-01T10:00:00');
const newerCompleted = payment(2, 'COMPLETED', '2026-10-03T10:00:00');
const pendingWithoutDate = payment(3, 'PENDING');
const pendingWithDate = payment(4, 'PENDING', '2026-10-02T10:00:00');
const failed = payment(5, 'FAILED');
const refunded = payment(6, 'REFUNDED', '2026-10-03T10:00:00');
const completedWithoutDate = payment(7, 'COMPLETED');
const payments = [olderCompleted, newerCompleted, pendingWithoutDate, pendingWithDate, failed, refunded, completedWithoutDate];

describe('PaymentHistory', () => {
  let api: { paymentsForCompany: ReturnType<typeof vi.fn>; refundPayment: ReturnType<typeof vi.fn> };
  const setup = (options: { source?: Observable<Payment[]>; buyer?: boolean } = {}) => {
    const buyer = options.buyer ?? true;
    api = { paymentsForCompany: vi.fn(() => options.source ?? of(payments)), refundPayment: vi.fn(() => of({ ...newerCompleted, status: 'REFUNDED' })) };
    TestBed.configureTestingModule({ imports: [PaymentHistory, TranslateModule.forRoot()], providers: [
      provideRouter([]), { provide: OrderingApi, useValue: api },
      { provide: IamStore, useValue: { role: () => (buyer ? 'BUYER' : 'PROVIDER'), isBuyer: () => buyer, companyId: () => 4 } },
    ] });
    const fixture = TestBed.createComponent(PaymentHistory);
    return { fixture, view: fixture.componentInstance as any };
  };
  /** Cambia el diálogo real por uno falso cuyo cierre controla la prueba. */
  const fakeDialog = (view: any) => {
    const closed = new Subject<unknown>();
    const ref = { afterClosed: () => closed, close: vi.fn() };
    const open = vi.spyOn(view.dialog, 'open').mockReturnValue(ref as any);
    return { open, ref, closed };
  };
  beforeEach(() => TestBed.resetTestingModule());

  it('requests the company payments when the view is created', () => {
    const { view } = setup();
    expect(api.paymentsForCompany).toHaveBeenCalledExactlyOnceWith(4);
    expect(view.store.payments()).toEqual(payments);
    expect(view.store.loading()).toBe(false);
  });

  it('keeps the loading state while the payments request is pending', () => {
    const pending = new Subject<Payment[]>();
    const { view } = setup({ source: pending });
    expect(view.store.loading()).toBe(true);
    pending.next(payments);
    pending.complete();
    expect(view.store.loading()).toBe(false);
    expect(view.store.payments()).toEqual(payments);
  });

  it('does not request payments when the user is not a buyer', () => {
    const { view } = setup({ buyer: false });
    expect(api.paymentsForCompany).not.toHaveBeenCalled();
    expect(view.store.payments()).toEqual([]);
    expect(view.store.error()).toBe('ordering.missing-organization');
  });

  it('lists pending payments first, then the most recently paid, then the highest id', () => {
    const { view } = setup();
    expect(view.filtered().map((row: Payment) => row.id)).toEqual([4, 3, 6, 2, 1, 7, 5]);
  });

  it('shows every payment when the status filter is empty', () => {
    const { view } = setup();
    expect(view.status()).toBe('');
    expect(view.filtered()).toHaveLength(payments.length);
  });

  it('shows only the payments with the selected status and keeps their order', () => {
    const { view } = setup();
    const expected: Record<string, number[]> = { PENDING: [4, 3], COMPLETED: [2, 1, 7], FAILED: [5], REFUNDED: [6] };
    expect(view.statuses).toEqual(Object.keys(expected));
    for (const [status, ids] of Object.entries(expected)) {
      view.status.set(status);
      expect(view.filtered().map((row: Payment) => row.id)).toEqual(ids);
    }
    view.status.set('');
    expect(view.filtered()).toHaveLength(payments.length);
  });

  it('ignores refund requests for payments that are not completed', () => {
    const { view } = setup();
    const { open } = fakeDialog(view);
    for (const row of payments.filter(item => item.status !== 'COMPLETED')) view.requestRefund(row);
    expect(open).not.toHaveBeenCalled();
    expect(view.selectedPayment()).toBeNull();
  });

  it('ignores a refund request while a confirmation is already open', () => {
    const { view } = setup();
    const { open } = fakeDialog(view);
    view.requestRefund(newerCompleted);
    view.requestRefund(olderCompleted);
    expect(open).toHaveBeenCalledTimes(1);
    expect(view.selectedPayment()).toBe(newerCompleted);
  });

  it('ignores a refund request while another refund is in progress', () => {
    const { view } = setup();
    const { open } = fakeDialog(view);
    view.store.refundingId.set(olderCompleted.id);
    view.requestRefund(newerCompleted);
    expect(open).not.toHaveBeenCalled();
    expect(view.selectedPayment()).toBeNull();
  });

  it('ignores a refund request while the store is loading', () => {
    const { view } = setup({ source: new Subject<Payment[]>() });
    const { open } = fakeDialog(view);
    expect(view.store.loading()).toBe(true);
    view.requestRefund(newerCompleted);
    expect(open).not.toHaveBeenCalled();
    expect(view.selectedPayment()).toBeNull();
  });

  it('opens the confirmation dialog and keeps the selected payment while it is open', () => {
    const { view } = setup();
    const { open } = fakeDialog(view);
    view.requestRefund(newerCompleted);
    expect(open).toHaveBeenCalledTimes(1);
    expect(view.selectedPayment()).toBe(newerCompleted);
    expect(api.refundPayment).not.toHaveBeenCalled();
  });

  it('refunds the payment and clears the selection when the dialog is accepted', () => {
    const { view } = setup();
    const { closed } = fakeDialog(view);
    view.requestRefund(newerCompleted);
    closed.next(true);
    expect(api.refundPayment).toHaveBeenCalledExactlyOnceWith(newerCompleted.id);
    expect(view.selectedPayment()).toBeNull();
    expect(view.store.payments().find((row: Payment) => row.id === newerCompleted.id).status).toBe('REFUNDED');
  });

  it('does not refund when the dialog is cancelled or closed without an exact true answer', () => {
    for (const answer of [false, undefined, null, 'true']) {
      TestBed.resetTestingModule();
      const { view } = setup();
      const { closed } = fakeDialog(view);
      view.requestRefund(newerCompleted);
      closed.next(answer);
      expect(api.refundPayment).not.toHaveBeenCalled();
      expect(view.selectedPayment()).toBeNull();
    }
  });

  it('allows a new confirmation after the previous dialog is closed', () => {
    const { view } = setup();
    const { open, closed } = fakeDialog(view);
    view.requestRefund(newerCompleted);
    closed.next(false);
    view.requestRefund(olderCompleted);
    expect(open).toHaveBeenCalledTimes(2);
    expect(view.selectedPayment()).toBe(olderCompleted);
  });

  it('closes the open confirmation dialog when the view is destroyed', () => {
    const { fixture, view } = setup();
    const { ref } = fakeDialog(view);
    view.requestRefund(newerCompleted);
    fixture.destroy();
    expect(ref.close).toHaveBeenCalledTimes(1);
  });
});
