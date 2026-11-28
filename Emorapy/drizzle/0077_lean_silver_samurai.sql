ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_validation_provider_check" CHECK (("provider_exposure_attempts"."validation_outcome" = 'pending'
          and "provider_exposure_attempts"."provider_outcome" in ('dispatched', 'completed'))
        or ("provider_exposure_attempts"."validation_outcome" = 'validated'
          and "provider_exposure_attempts"."provider_outcome" = 'completed')
        or ("provider_exposure_attempts"."validation_outcome" = 'rejected'
          and "provider_exposure_attempts"."provider_outcome" in ('completed', 'failed', 'delivery_unknown')));