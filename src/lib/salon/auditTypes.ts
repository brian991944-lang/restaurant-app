/**
 * Shapes shared by the Salón audit action and its sheet. They live here, not
 * in the actions file: a 'use server' module may export nothing but server
 * actions.
 */

export type SalonAuditLineView = {
    ingredientId: string;
    name: string;
    expectedFront: number;
    expectedBodega: number;
    countedFront: number;
    countedBodega: number;
};

export type SalonAuditView = {
    id: string;
    auditedAt: string;
    lines: SalonAuditLineView[];
};

export type SalonAuditErrorCode = 'NOT_ADMIN' | 'EMPTY' | 'BAD_QTY' | 'COUNT_TOAST' | 'FAILED';

export type SalonItemErrorCode = 'NOT_ADMIN' | 'BAD_NAME' | 'BAD_GROUP' | 'BAD_QTY' | 'DUPLICATE' | 'FAILED';

export type SalonDeliveryErrorCode = 'NOT_ADMIN' | 'EMPTY' | 'BAD_QTY' | 'FAILED';
