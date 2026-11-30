package ro.gangstyle.api.model;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.Indexed;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

// Persists revoked JWTs in MongoDB so logout survives server restarts.
@Document(collection = "revoked_tokens")
public class RevokedToken {

    @Id
    private String tokenHash;

    // MongoDB TTL index: auto-deletes expired tokens when expiresAt is reached.
    @Indexed(expireAfter = "0s")
    private Instant expiresAt;

    public RevokedToken() {}

    public RevokedToken(String tokenHash, Instant expiresAt) {
        this.tokenHash = tokenHash;
        this.expiresAt = expiresAt;
    }

    public String getTokenHash() { return tokenHash; }
    public void setTokenHash(String tokenHash) { this.tokenHash = tokenHash; }

    public Instant getExpiresAt() { return expiresAt; }
    public void setExpiresAt(Instant expiresAt) { this.expiresAt = expiresAt; }
}
