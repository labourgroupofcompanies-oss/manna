import React, { useState } from 'react';
import { orderService } from '../../services/orders/orderService';
import { toFriendlyErrorMessage } from '../../utils/errorMessages';
import './ExperienceFeedbackModal.css';

interface ExperienceFeedbackModalProps {
  orderReference?: string | null;
  customerPhone?: string | null;
  onClose: () => void;
  onSubmitted?: (result: { rideRating: number; appRating: number; comment?: string }) => void;
}

const RATING_LABELS = ['', 'Poor', 'Fair', 'Good', 'Very Good', 'Excellent'];

export const ExperienceFeedbackModal: React.FC<ExperienceFeedbackModalProps> = ({
  orderReference,
  customerPhone,
  onClose,
  onSubmitted
}) => {
  const [rideRating, setRideRating] = useState(0);
  const [appRating, setAppRating] = useState(0);
  const [comment, setComment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const canSubmit = rideRating > 0 && appRating > 0 && !isSubmitting;

  const handleDismiss = () => {
    orderService.dismissExperiencePopup(orderReference);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await orderService.submitExperienceFeedback({
        orderReference,
        customerPhone,
        rideRating,
        appRating,
        comment
      });

      if (!res.success) {
        setErrorMessage(
          toFriendlyErrorMessage(res.error, 'Could not save your feedback. Please try again.')
        );
        return;
      }

      setSubmitted(true);
      if (onSubmitted) {
        onSubmitted({
          rideRating,
          appRating,
          comment: comment.trim() || undefined
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="exp-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="exp-modal-title"
      onClick={submitted ? onClose : handleDismiss}
    >
      <div className="exp-modal-card" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="exp-modal-close"
          onClick={submitted ? onClose : handleDismiss}
          aria-label="Close feedback popup"
        >
          &times;
        </button>

        {submitted ? (
          <div className="exp-modal-thanks">
            <div className="exp-thanks-icon" aria-hidden="true">
              <i className="fa-solid fa-check" />
            </div>
            <h3 id="exp-modal-title" className="exp-modal-title">
              Thank you!
            </h3>
            <p className="exp-modal-subtitle">
              Your feedback helps us improve your rides and the app.
            </p>
            <button type="button" className="exp-btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="exp-modal-form">
            <div className="exp-modal-header">
              <h3 id="exp-modal-title" className="exp-modal-title">
                How was your experience?
              </h3>
              <p className="exp-modal-subtitle">
                {orderReference ? `Ride ${orderReference}` : 'Quick feedback — takes 5 seconds.'}
              </p>
            </div>

            <div className="exp-rating-section">
              <div className="exp-rating-label-row">
                <span className="exp-rating-label">Your ride</span>
                {rideRating > 0 && (
                  <span className="exp-rating-hint">{RATING_LABELS[rideRating]}</span>
                )}
              </div>
              <div className="exp-stars-row" role="radiogroup" aria-label="Rate your ride experience">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    role="radio"
                    aria-checked={rideRating === star}
                    aria-label={`${star} star${star > 1 ? 's' : ''} for ride`}
                    className={`exp-star-btn ${star <= rideRating ? 'active' : ''}`}
                    onClick={() => {
                      setRideRating(star);
                      if (errorMessage) setErrorMessage(null);
                    }}
                  >
                    ★
                  </button>
                ))}
              </div>
            </div>

            <div className="exp-rating-section">
              <div className="exp-rating-label-row">
                <span className="exp-rating-label">The app</span>
                {appRating > 0 && (
                  <span className="exp-rating-hint">{RATING_LABELS[appRating]}</span>
                )}
              </div>
              <div className="exp-stars-row" role="radiogroup" aria-label="Rate your app experience">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    role="radio"
                    aria-checked={appRating === star}
                    aria-label={`${star} star${star > 1 ? 's' : ''} for app`}
                    className={`exp-star-btn ${star <= appRating ? 'active' : ''}`}
                    onClick={() => {
                      setAppRating(star);
                      if (errorMessage) setErrorMessage(null);
                    }}
                  >
                    ★
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Short comment (optional)"
              maxLength={300}
              className="exp-comment-input"
              aria-label="Short comment (optional)"
            />

            {errorMessage && (
              <p className="exp-error-text" role="alert">
                {errorMessage}
              </p>
            )}

            <div className="exp-modal-actions">
              <button
                type="button"
                className="exp-btn-secondary"
                onClick={handleDismiss}
                disabled={isSubmitting}
              >
                Skip
              </button>
              <button
                type="submit"
                className="exp-btn-primary"
                disabled={!canSubmit}
              >
                {isSubmitting ? 'Sending...' : 'Submit'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
