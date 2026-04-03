# Incident Response Handbook

## Severity 1 Classification

A Severity 1 incident is any event that causes a total outage of the customer login, checkout, or core API path for more than five minutes, or any confirmed compromise of production credentials.

## Escalation and Notification

The incident commander must notify the executive incident channel within thirty minutes after declaring a Severity 1 incident.

External customer communications for Severity 1 incidents must begin within sixty minutes unless Legal approves a delay.

## Containment

Teams must rotate exposed secrets immediately and isolate affected hosts from the production network before restoring service.

## Evidence Preservation

Relevant logs, memory captures, and forensic images for Severity 1 and Severity 2 incidents must be retained for two years.

If Legal issues a hold notice, the retention clock pauses until the hold is released in writing.

## Post-Incident Review

A written post-incident review is required within five business days after service restoration for every Severity 1 incident.
