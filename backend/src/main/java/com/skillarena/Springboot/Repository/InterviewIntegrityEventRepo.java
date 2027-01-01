
package com.skillarena.Springboot.Repository;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;

import com.skillarena.Springboot.Entity.InterviewIntegrityEventEntity;

public interface InterviewIntegrityEventRepo
        extends JpaRepository<InterviewIntegrityEventEntity, Long> {

    long countBySessionIdAndUserEmail(Long sessionId, String userEmail);

    List<InterviewIntegrityEventEntity> findBySessionIdAndUserEmail(
            Long sessionId,
            String userEmail);
}
