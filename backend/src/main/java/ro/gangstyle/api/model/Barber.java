package ro.gangstyle.api.model;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.Indexed;
import org.springframework.data.mongodb.core.mapping.Document;
import java.util.List;

@Document(collection = "barbers")
public class Barber {
    @Id
    private String id;

    @Indexed(unique = true)
    private String slug; // filip, sebi

    private String name;
    private String bio;
    private String phone;
    private List<String> specialties;
    private List<String> portfolio;

    public Barber() {}

    public Barber(String slug, String name, String bio, List<String> specialties, List<String> portfolio) {
        this.slug = slug;
        this.name = name;
        this.bio = bio;
        this.specialties = specialties;
        this.portfolio = portfolio;
    }

    public Barber(String slug, String name, String bio, String phone, List<String> specialties, List<String> portfolio) {
        this.slug = slug;
        this.name = name;
        this.bio = bio;
        this.phone = phone;
        this.specialties = specialties;
        this.portfolio = portfolio;
    }

    public Barber(String id, String slug, String name, String bio, String phone, List<String> specialties, List<String> portfolio) {
        this.id = id;
        this.slug = slug;
        this.name = name;
        this.bio = bio;
        this.phone = phone;
        this.specialties = specialties;
        this.portfolio = portfolio;
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public String getSlug() { return slug; }
    public void setSlug(String slug) { this.slug = slug; }

    public String getName() { return name; }
    public void setName(String name) { this.name = name; }

    public String getBio() { return bio; }
    public void setBio(String bio) { this.bio = bio; }

    public String getPhone() { return phone; }
    public void setPhone(String phone) { this.phone = phone; }

    public List<String> getSpecialties() { return specialties; }
    public void setSpecialties(List<String> specialties) { this.specialties = specialties; }

    public List<String> getPortfolio() { return portfolio; }
    public void setPortfolio(List<String> portfolio) { this.portfolio = portfolio; }
}
