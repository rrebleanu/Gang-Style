package ro.gangstyle.api.repository;

import org.springframework.data.mongodb.repository.MongoRepository;
import ro.gangstyle.api.model.RevokedToken;

// Stores SHA-256 hashes of revoked JWTs for persistent logout enforcement.
public interface RevokedTokenRepository extends MongoRepository<RevokedToken, String> {
}
