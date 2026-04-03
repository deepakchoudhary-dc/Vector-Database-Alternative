# Production Security Policy

## 1. Access Control

Production access is restricted to authorized personnel with a documented business need. Shared accounts are prohibited.

### 1.1 Approval Workflow

Managers must approve initial access. Security must approve privileged access. All approvals must be recorded in the access management system before credentials are activated.

### 1.2 Authentication

Personnel with production access must use phishing-resistant multi-factor authentication. Service accounts must use short-lived credentials issued by the platform identity system.

## 2. Logging and Monitoring

All privileged commands, authentication events, and data export actions must be logged. Security logs must be retained for at least one year and reviewed for anomalous behavior each business day.

## 3. Change Management

Emergency production changes require retrospective review within two business days. Standard changes must be linked to a ticket, reviewed by a peer, and deployed through the approved release pipeline.

## 4. Incident Support

During a security incident, temporary escalation may be granted for containment and recovery. The incident commander must document the reason, duration, and approver for each temporary privilege elevation.
